# Raspberry Pi 3 – Machine Learning til intelligent udlånsskab

**Udkast til Rinus' del** af 3.-semesterprojektet. Koden hjælper med at genkende
**genstandstyper ved aflevering** og gemme en lokal afleveringshændelse.

**Ikke en færdig løsning:** ZIP'en indeholder ikke træningsbilleder eller en
færdigtrænet model. Den styrer ikke den fysiske lås, og Azure-synkronisering,
RFID/PIN samt øvrig backend skal integreres separat.

## 1. Indhold

- `scripts/train_model.py` – træning af MobileNetV2 på **PC** og eksport til `.tflite`
- `scripts/capture_image.py` – foto fra Pi-kamera (Picamera2) eller USB-webcam
- `scripts/predict_return.py` – ML-inference, regelkontrol og SQLite
- `scripts/demo_uden_hardware.py` – kør F11/F12 uden TensorFlow, kamera eller Pi
- `udlaan_ml/decision.py` – krav F11/F12
- `udlaan_ml/database.py` – SQLite-hændelser med unikke hændelses-id'er
- `udlaan_ml/mqtt.py` – valgfri MQTT-publicering
- `tests/` – tests af F11/F12 og SQLite
- `docs/TESTPLAN.md`, `docs/ARKITEKTUR.md` – rapport- og integrationsnoter

## 2. Start NU uden komponenter (Windows/Linux/Fedora)

Åbn en terminal **i denne mappe** og kør:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m scripts.demo_uden_hardware --door-closed
python -m scripts.demo_uden_hardware --door-closed --predicted arduino --confidence 0.99
python -m scripts.demo_uden_hardware --door-closed --predicted raspberry_pi --confidence 0.55
```

På Windows aktiveres miljøet typisk med `.venv\Scripts\activate`.
Testkørslerne gemmes i `data/udlaan.db`. De bruger **simulerede** ML-resultater.
Uden `--door-closed` giver koden `AFVENTER_LAAGE`.

## 3. Indsaml egne billeder

Opret klassemappestruktur under `dataset/train`, `dataset/val`, `dataset/test`.
Eksempel: `arduino`, `raspberry_pi`, `tom` (tomt skab). Se `dataset/README.md`.

**Vigtigt:** Klassenavne bruges direkte af modellen og skal være identiske i
alle datasplit. Fotos skal tages med et fast kamera, i skabet, i flere lysforhold.
Læg ikke billeder af personer eller lånte enheders personlige data på GitHub.

## 4. Træn en model på din computer – IKKE på Pi 3

Efter at I har samlet egne billeder:

```bash
python3 -m venv .venv-train
source .venv-train/bin/activate
python -m pip install -r requirements-train.txt
python -m scripts.train_model --dataset dataset --out models --epochs 8
```

**Internet kræves ved første træning** til download af fortrænede MobileNetV2-vægte.
`--no-pretrained` træner hele netværket fra bunden. **Med få hundrede billeder
virker det i praksis ikke** (afprøvet: modellen gætter, 33 % ved 3 klasser).
Brug det kun, hvis I har mange tusinde billeder.

Træningen gemmer:

```text
models/udlaan_model.tflite
models/labels.txt
models/udlaan_model.keras
models/traening.json
models/confusion_matrix.csv    (hvis dataset/test er udfyldt)
```

Testbilleder **må ikke** være brugt under træning. De bruges til rapportens
ML-test (confusion matrix og analyse af falske godkendelser).

## 5. Kør modellen på Raspberry Pi 3

Anvend Raspberry Pi OS og et kompatibelt Python-miljø. På Raspberry Pi OS kan
kamera og OpenCV typisk installeres via systempakker:

```bash
sudo apt update
sudo apt install python3-picamera2 python3-opencv python3-numpy python3-venv python3-pil
python3 -m venv --system-site-packages .venv
source .venv/bin/activate
python -m pip install paho-mqtt
```

Installér dernæst LiteRT-interpreteren (efterfølgeren til `tflite-runtime`):

```bash
python -m pip install ai-edge-litert
```

**Pi'en SKAL køre et 64-bit OS** (`uname -m` skal vise `aarch64`). `ai-edge-litert`
har kun ARM-wheels til 64-bit (Python 3.10–3.14). Det gamle `tflite-runtime`
stopper ved Python 3.11, så det virker ikke på nyere Raspberry Pi OS/Ubuntu.
Raspberry Pi 3 understøtter 64-bit. Tjekket på PyPI november 2026.

**Ubuntu i stedet for Raspberry Pi OS:** kamerastakken virker først fra
Ubuntu 25.04. Installér `python3-picamera2` med apt og brug også her
`--system-site-packages`, når venv oprettes.

Kopiér `models/udlaan_model.tflite` og `models/labels.txt` fra din PC til Pi'en.

Tag et billede med et Raspberry Pi-kamera:

```bash
python -m scripts.capture_image --source picamera2 --output billeder/aflevering.jpg
```

Eller med USB-webcam (kan også bruges på PC med OpenCV installeret):

```bash
python -m scripts.capture_image --source usb --device 0 --output billeder/aflevering.jpg
```

Test en aflevering med en **manuelt simuleret lukket låge**:

```bash
python -m scripts.predict_return --image billeder/aflevering.jpg --expected raspberry_pi --door-closed
```

Læs `data/udlaan.db` i en SQLite-browser, eller brug Python til at hente data.
Hvis resultaterne er for usikre, anvendes `AFVENTER_KONTROL`.
Standardgrænsen er **0,85**, som kun er et startforslag, ikke en valideret grænse.

## 6. MQTT (valgfrit, til senere integration)

Start først en lokal MQTT-broker. Brug fx:

```bash
python -m scripts.predict_return --image billeder/aflevering.jpg \
  --expected raspberry_pi --door-closed \
  --mqtt-host localhost --mqtt-port 1883 \
  --mqtt-topic udlaan/aflevering/resultat
```

MQTT sendes med QoS 1 og et unikt `event_id`. **Det garanterer ikke
præcis én registrering i Azure.** Det kræver separat deduplikering på serveren
med `event_id` som unik nøgle og genforsøg af ikke-bekræftede hændelser.

Eksterne brokers kræver `MQTT_TLS=1`. Sæt evt. `MQTT_CA_CERT`, `MQTT_USERNAME`,
`MQTT_PASSWORD` som miljøvariabler. Udlån og adgang må ikke kunne godkendes
alene ud fra en MQTT-besked uden korrekt autentifikation og autorisation.

## 7. Hvordan koden passer til jeres krav

- **F11:** `GODKENDT` returneres først fra workflow efter lukket låge,
  korrekt genstandstype, tilstrækkelig score og vellykket SQLite-gemning.
- **F12:** Forkert klasse eller lav score giver `AFVENTER_KONTROL`.
- **F13:** Local-first-lagring er påbegyndt; robust offline/Azure-sync er **ikke** lavet.
- **F14/F15:** Adgangskontrol og læserettigheder er **ikke** lavet i dette modul.

## 8. Rapport og sikkerhed

Notér antal billeder, klasser, modelversion, versionsnummer af afhængigheder,
resultater fra confusion matrix, grænseværdi og især falske godkendelser.
Softmax-score er **ikke** et sikkert bevis på at genstanden er rigtig; en
ukendt genstand kan stadig få høj score. En ekstra sensor eller manuel kontrol
kan blive nødvendig.

Den fysiske lås må **ikke** styres alene af ML-modellens output. Bekræft altid
adgangstilladelser på serveren og beslut, hvad der skal ske ved strøm/netfejl.

## 9. Officielle referencer

- Raspberry Pi Camera Software: https://www.raspberrypi.com/documentation/accessories/camera-software.html
- TensorFlow Lite Python quickstart: https://developers.google.com/edge/litert/microcontrollers/python
- TensorFlow MobileNetV2 preprocessing: https://www.tensorflow.org/api_docs/python/tf/keras/applications/mobilenet_v2/preprocess_input
- TensorFlow TFLite conversion: https://www.tensorflow.org/lite/convert

## Kameratjeneste via MQTT (`scripts/kamera_service.py`)

Gør Pi'en til en del af systemet: lytter på `kamera/anmodning`, tager billede,
kører modellen, gemmer lokalt og svarer på `kamera/resultat` (base-topic
`udlaansskab/skab1/`, se gruppens MQTT-aftale).

```bash
# På Pi'en (broker på samme maskine):
.venv/bin/python -m scripts.kamera_service --lens-position 5.9
# Test uden kamera:
.venv/bin/python -m scripts.kamera_service --test-billede dataset/test/usb_stik/1.jpg
```

Simulér backend og Arduino fra en anden terminal:
```bash
mosquitto_sub -h localhost -t 'udlaansskab/#' -v            # se alt
mosquitto_pub -h localhost -r -t udlaansskab/skab1/laage/status -m '{"lukket":true}'
mosquitto_pub -h localhost -t udlaansskab/skab1/kamera/anmodning \
  -m '{"anmodning_id":"a1","forventet_type":"usb_stik","udlaan_id":42}'
```

Sikkerhedsregler:
- Lågens status kommer fra `laage/status` (retained). Ukendt status = ikke lukket → aldrig `GODKENDT`.
- Ugyldige beskeder afvises; har de et `anmodning_id`, svares med `status: "FEJL"`.
- Samme `anmodning_id` to gange (QoS 1 kan levere dubletter) giver samme svar og gemmes kun én gang.
- `pi/forbindelse`: `online`/`offline`, med Last Will ved nedbrud.
- Svaret indeholder `billede_ms` og `inference_ms` til måling af ydeevne.
- Ekstern broker kræver `MQTT_TLS=1`; ukrypteret kun mod localhost.
