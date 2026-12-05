# Raspberry Pi – billedgenkendelse ved aflevering

Delsystemet tager et billede af skabets plads, når en genstand afleveres. Det
klassificerer genstanden med en TFLite-model og afgør, om afleveringen kan
godkendes. Resultatet gemmes i en lokal SQLite-database og kan sendes via MQTT.

## Struktur

| Sti | Indhold |
|---|---|
| `udlaan_ml/decision.py` | Beslutningsregler (krav F11/F12) |
| `udlaan_ml/classifier.py` | TFLite-inference |
| `udlaan_ml/database.py` | SQLite-lagring af hændelser med unikt `event_id` |
| `udlaan_ml/workflow.py` | Samler vurdering og lagring |
| `udlaan_ml/mqtt.py` | Valgfri MQTT-publicering |
| `scripts/train_model.py` | Træning af MobileNetV2 (transfer learning) og eksport til `.tflite` |
| `scripts/capture_image.py` | Billede fra Pi-kamera (Picamera2) eller USB-webcam |
| `scripts/predict_return.py` | Kører en aflevering: inference, vurdering, lagring, MQTT |
| `scripts/demo_uden_hardware.py` | Kører vurdering og lagring med simuleret ML-resultat |
| `tests/` | Pytest-tests af beslutningsregler og lagring |
| `docs/` | Arkitektur, testplan og testresultater |

Alle kommandoer køres fra mappen `raspberry_pi/`.

## Beslutningsregler

| Betingelse | Status |
|---|---|
| Lågen er ikke lukket | `AFVENTER_LAAGE` |
| Score under grænsen (standard 0,85) | `AFVENTER_KONTROL` |
| Genkendt type ≠ forventet type | `AFVENTER_KONTROL` |
| Ellers, og hændelsen er gemt i SQLite | `GODKENDT` |

Klassen `tom` (tom plads) kan ikke være en forventet genstandstype.

## Test uden hardware

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m scripts.demo_uden_hardware --door-closed
python -m scripts.demo_uden_hardware --door-closed --predicted arduino --confidence 0.99
python -m scripts.demo_uden_hardware --door-closed --predicted raspberry_pi --confidence 0.55
```

## Træning (på PC, ikke på Pi 3)

Billederne skal ligge i `dataset/{train,val,test}/<klasse>/*.jpg`. Se `dataset/README.md`.
Billeder og modelfiler committes ikke.

```bash
python3 -m venv .venv-train
source .venv-train/bin/activate
python -m pip install -r requirements-train.txt
python -m scripts.train_model --dataset dataset --out models --epochs 8
```

Output i `models/`: `udlaan_model.tflite`, `udlaan_model.keras`, `labels.txt`,
`traening.json` og `confusion_matrix.csv` (kun hvis der er et testsæt).

## Kørsel på Raspberry Pi 3

Pi'en kræver et 64-bit OS (`uname -m` skal give `aarch64`), fordi `ai-edge-litert`
kun findes til 64-bit ARM. På Ubuntu virker kamerastakken først fra 25.04.

```bash
sudo apt install python3-picamera2 python3-opencv python3-numpy python3-venv python3-pil
python3 -m venv --system-site-packages .venv
source .venv/bin/activate
python -m pip install -r requirements-pi.txt ai-edge-litert
```

Kopiér `models/udlaan_model.tflite` og `models/labels.txt` til Pi'en. Kør derefter:

```bash
python -m scripts.capture_image --source picamera2 --output billeder/aflevering.jpg
python -m scripts.predict_return --image billeder/aflevering.jpg --expected usb_stik --door-closed
```

Til et USB-webcam bruges `--source usb --device 0`. Lågens tilstand er indtil
videre simuleret med `--door-closed` i `predict_return.py`. Kameratjenesten læser i stedet lågens status fra MQTT (se nedenfor).

## MQTT (valgfrit)

```bash
python -m scripts.predict_return --image billeder/aflevering.jpg --expected usb_stik \
  --door-closed --mqtt-host localhost --mqtt-port 1883 --mqtt-topic udlaan/aflevering/resultat
```

Beskeder sendes med QoS 1 og et unikt `event_id`. Modtageren skal selv
deduplikere på `event_id`. Eksterne brokere kræver `MQTT_TLS=1`. Du kan også
sætte `MQTT_CA_CERT`, `MQTT_USERNAME` og `MQTT_PASSWORD`.

## Testresultat 22-11-2026

Filerne ligger i `docs/testresultater/2026-11-22/`. Modellen er trænet med
MobileNetV2 i 8 epoker på klasserne `sd_adapter`, `tom` og `usb_stik`. Der var
10 trænings-, 3 validerings- og 3 testbilleder pr. klasse, taget uden for skabet.

**Test:** 7 af 9 rigtige (78 %).

| faktisk \ forudsagt | sd_adapter | tom | usb_stik |
|---|---|---|---|
| sd_adapter | 2 | 0 | 1 |
| tom | 0 | 3 | 0 |
| usb_stik | 1 | 0 | 2 |

SD-adapter og USB-stik forveksles én gang hver. Ved grænsen 0,85 blev begge fanget (sikkerhed 0,72 og 0,47 → `AFVENTER_KONTROL`), så der var ingen falske godkendelser – men heller ingen korrekte godkendelser.
Testsættet er for lille til at være pålideligt. Modellen skal gentrænes med
billeder fra skabets kamera (#36).

## Testresultat 24-11-2026

Kameratjenesten testet end-to-end over MQTT på test-Pi (uden TLS, testbillede,
simuleret backend og Arduino). Inference 41,5 ms i gennemsnit over 10 kørsler,
194 ms første gang. Se `docs/testresultater/2026-11-24/mqtt_end_to_end.txt`.

## Begrænsninger

- Delsystemet styrer ikke låsen. Låsen må ikke styres alene af modellens output.
- En softmax-score beviser ikke, at genstanden er den rigtige. En ukendt
  genstand kan også få høj score.
- Grænsen på 0,85 er ikke valideret.
- Lågesensor, RFID/PIN, adgangskontrol (F14/F15) og Azure-synkronisering (F13)
  er ikke en del af dette delsystem.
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

Simulér backend og ESP32 fra en anden terminal på en isoleret testbroker.
```bash
mosquitto_sub -h localhost -t 'locker/01/#' -t 'udlaansskab/skab1/#' -v
mosquitto_pub -h localhost -r -t locker/01/status \
  -m '{"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","online":true}'
mosquitto_pub -h localhost -r -t locker/01/state \
  -m '{"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","door_known":true,"door_closed":true}'
mosquitto_pub -h localhost -t udlaansskab/skab1/kamera/anmodning \
  -m '{"anmodning_id":"a1","forventet_type":"usb_stik","udlaan_id":42}'
```

Sikkerhedsregler:
- Kameraet kræver en live lågemåling fra `locker/<id>/state` under samme opstart som online-status. Uden en kendt lukket låge inden for 15 sekunder kan kameraet ikke svare `GODKENDT`.
- Ugyldige beskeder afvises; har de et `anmodning_id`, svares med `status: "FEJL"`.
- Samme `anmodning_id` to gange (QoS 1 kan levere dubletter) giver samme svar og gemmes kun én gang.
- `pi/forbindelse`: `online`/`offline`, med Last Will ved nedbrud.
- Svaret indeholder `billede_ms` og `inference_ms` til måling af ydeevne.
- Ekstern broker kræver `MQTT_TLS=1`; ukrypteret kun mod localhost.
