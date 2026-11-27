# Raspberry Pi og MQTT

Pi-tjenesten (#15) abonnerer på de aftalte MQTT-topics, validerer beskederne og gemmer dem i lokal SQLite. Et læsende FastAPI-API viser hændelser og seneste tilstand. Udbakken sender hændelser videre til central API over HTTPS, når `CENTRAL_API_URL` er sat. Endpoint, token og svarformat er et forslag, der afventer aftale med den webansvarlige. Låsekommandoer er ikke lavet. Brokeropsætningen med login, ACL og TLS er beskrevet i [infra/raspberry-pi](../../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls).

## Start

```bash
cd services/local-api
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn local_api.app:app --host 127.0.0.1 --port 8000
```

API'et har ingen login. Bind det derfor kun til `127.0.0.1`. Det må ikke eksponeres på netværket, før adgangskontrol er aftalt (#22).

| Miljøvariabel | Standard | Betydning |
| --- | --- | --- |
| `MQTT_HOST` / `MQTT_PORT` | `localhost` / `1883` | Broker. Ekstern broker kræver `MQTT_TLS=1`. |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | – | Valgfri MQTT-login. Commit aldrig værdierne. |
| `MQTT_TLS` / `MQTT_CA_CERT` | – | `MQTT_TLS=1` slår TLS til, evt. med eget CA-certifikat. |
| `SKAB` | `skab1` | Bruges i topic `udlaansskab/<skab>/…`. |
| `LOCAL_API_DB` | `data/local_api.db` | SQLite-fil. Ignoreres af Git. |
| `LOCAL_API_MQTT` | `1` | `0` starter API'et uden MQTT (test). |
| `CENTRAL_API_URL` | – | Adresse hændelserne sendes til. Tom = ingen afsendelse, hændelserne venter i udbakken. Kræver `https://` (`http://` kun til localhost) og må ikke indeholde login eller query. |
| `CENTRAL_API_TOKEN` | – | Bearer-token til central API. Kræves sammen med `CENTRAL_API_URL`. Commit aldrig værdien. |
| `CENTRAL_API_CA_CERT` | – | Valgfrit CA-certifikat, hvis serveren ikke bruger et offentligt certifikat. |
| `VIDERESEND_INTERVAL` | `5` | Sekunder mellem forsøg på at tømme udbakken. |

## MQTT

Den fælles aftale står i [docs/MQTT.md](../../docs/MQTT.md). Tjenesten lytter kun på disse topics under `udlaansskab/<skab>/`. Den abonnerer aldrig på `laas/kommando` eller andre kommandoer.

| Topic | Forventet besked | Gemmes |
| --- | --- | --- |
| `kamera/resultat` | JSON fra kameratjenesten med `anmodning_id` og `status` (`GODKENDT`, `AFVENTER_KONTROL`, `AFVENTER_LAAGE`, `FEJL`) | Én gang pr. `event_id`, eller pr. `anmodning_id` hvis `event_id` mangler |
| `laage/status` | `{"lukket": true}` | Kun når værdien ændres |
| `laas/status` | `{"laast": true}`. Feltnavnet er et forslag, der skal bekræftes med Arduino-koden | Kun når værdien ændres |
| `arduino/forbindelse`, `pi/forbindelse` | Tekst `online` / `offline` | Kun når værdien ændres |

Tjenesten melder selv `backend/forbindelse` = `online`/`offline` (retained, Last Will). Ugyldig JSON, forkerte felter, ukendte topics og beskeder over 4 KB afvises, logges og gemmes ikke.

## API

| Endpoint | Svar |
| --- | --- |
| `GET /health` | Status for database og MQTT, plus tællere for modtagne, gemte, dublerede og afviste beskeder. `503` hvis noget fejler. |
| `GET /haendelser?antal=50` | Seneste hændelser, nyeste først (1-500). |
| `GET /tilstand` | Seneste værdi for låge, lås og forbindelser. |

## Udbakke (videresendelse)

Alle gemte hændelser får et fast `uuid` og står som ventende i udbakken (`local_api/udbakke.py`), indtil de er sendt til central API. Eksisterende databaser opgraderes automatisk ved start.

| Tilstand | Betydning |
| --- | --- |
| Ventende | Ikke sendt endnu, eller prøves igen efter en midlertidig fejl. Ventetid 5 s, 10 s, 20 s … op til 15 min (±20 %) |
| Sendt | Modtageren har kvitteret. Sendes aldrig igen |
| Afvist | Modtageren har afvist den permanent. Sendes ikke igen, og årsagen gemmes |

`/health` viser `udbakke` med antal ventende, sendte, afviste og med fejl, plus tidspunktet for den ældste ventende hændelse.

`/health` viser også `videresendelse`, som er `true`, når afsenderen kører.

### Afsender til central API

`local_api/afsender.py` sender op til 50 hændelser ad gangen. Formatforslag til den webansvarlige:

```http
POST <CENTRAL_API_URL>
Authorization: Bearer <CENTRAL_API_TOKEN>
Content-Type: application/json

{"skab": "skab1", "haendelser": [
  {"haendelse_uuid": "…", "skab": "skab1", "emne": "laage/status", "data": {"lukket": true}, "modtaget_utc": "2026-11-26T12:00:00+00:00"}
]}
```

Forventet svar `200`:

```json
{"modtaget": ["<uuid>"], "afvist": [{"haendelse_uuid": "<uuid>", "aarsag": "Ukendt skab"}]}
```

| Svar | Udbakken |
| --- | --- |
| `200` med uuid i `modtaget` | Sendt |
| `200` med uuid i `afvist` | Afvist permanent med årsagen |
| `200` uden at nævne en hændelse | Prøves igen |
| Netværksfejl, timeout, omdirigering, `4xx`, `5xx`, ikke-JSON, forkert format eller svar over 256 KB | Hele portionen prøves igen. Intet markeres afvist |

Afsenderen følger ikke omdirigeringer, så tokenet ikke sendes til en anden adresse. TLS-certifikatet verificeres altid. Tokenet skrives ikke i logs eller i `sidste_fejl`. Et forkert token (`401`) giver fejl i loggen og en voksende udbakke, men ingen tabte hændelser.

### Falsk modtager

`tools/falsk_modtager.py` efterligner central API til test. Den kører kun på loopback og må kun bruges med testdata.

```bash
FALSK_TOKEN=test-token .venv/bin/uvicorn tools.falsk_modtager:app --host 127.0.0.1 --port 9000
CENTRAL_API_URL=http://127.0.0.1:9000/api/pi/haendelser CENTRAL_API_TOKEN=test-token \
  .venv/bin/uvicorn local_api.app:app --host 127.0.0.1 --port 8000
```

Skift tilstand med `curl -X POST 127.0.0.1:9000/test/tilstand -H 'content-type: application/json' -d '{"tilstand":"nede"}'`. Tilstandene er `ok`, `nede` (503), `afvis_kamera` og `tavs` (200 uden kvittering). `GET /test/status` viser modtagne hændelser og antal dubletter.

Modtageren skal fjerne dubletter på `haendelse_uuid`, fordi en hændelse kan blive sendt igen, hvis kvitteringen går tabt. Kun observationer fra de topics, tjenesten lytter på, kan videresendes. Udbakken kan aldrig indeholde en låsekommando.

## Test

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

Testresultat 25-11-2026, kun med testdata og uden hardware. 28 unit- og API-tests bestod. Ende-til-ende-prøve på en udviklingsmaskine med lokal Mosquitto og beskeder fra `mosquitto_pub` i kameratjenestens format: hændelser blev gemt, en QoS 1-dublet og en gentaget retained status blev ikke gemt igen, ugyldig JSON blev afvist, `laas/kommando` blev ignoreret, og `backend/forbindelse` skiftede fra `online` til `offline` ved stop.

Samme dag på en test-Pi (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) mod dens lokale Mosquitto med `SKAB=testskab` og beskeder fra `mosquitto_pub`: installation via `requirements.txt` lykkedes, og `/health` viste 6 modtaget, 3 gemt, 2 dubletter og 1 afvist. Ikke afprøvet endnu: projektets Raspberry Pi 3, Arduino/ESP32 og den rigtige kameratjeneste.

Testresultat 27-11-2026 for afsenderen, kun med testdata og uden hardware. 78 tests bestod, heraf 36 nye for afsender, kvittering, konfiguration og ende til ende mod den falske modtager i processen. Ende-til-ende-prøve på en udviklingsmaskine med midlertidig Mosquitto, Pi-tjenesten og den falske modtager som separate processer over HTTP på loopback: to hændelser fra `mosquitto_pub` blev sendt og kvitteret. Med modtageren i tilstand `nede` blev en ny hændelse liggende med `HTTP 503` og ét forsøg. Efter skift til `ok` blev den sendt ved næste forsøg 5 sekunder senere. Alle tre hændelser kom frem med samme uuid og måletid som i SQLite og uden dubletter. Tokenet optrådte ikke i nogen log. Ikke afprøvet endnu: HTTPS mod en rigtig server og Kalles central API, som ikke findes endnu.

Samme dag på test-Pi'en (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) med testdata, Pi'ens egen Mosquitto, `SKAB=testskab` og den falske modtager på loopback: 78 tests bestod. Hændelser fra `mosquitto_pub` blev sendt og kvitteret. Med modtageren i tilstand `nede` blev en hændelse liggende og blev sendt ved næste forsøg efter skift til `ok`. I tilstand `afvis_kamera` blev kun kamerahændelsen markeret som afvist med årsag. Forkert token gav `401`. Alle modtagne hændelser kom frem med samme uuid og måletid som i SQLite og uden dubletter, og tokenet optrådte ikke i nogen log. En gammel retained `laas/status` på brokeren blev modtaget og videresendt som forventet. Ikke afprøvet: HTTPS, Pi-tjenesten under systemd og projektets Raspberry Pi 3.

| Forbindelse | Pi-tjenestens ansvar | Aftales med |
| --- | --- | --- |
| ESP32 → Mosquitto → Pi-tjeneste | Knyt MQTT-klientens identitet til det tilladte skab og topic. Validér observationen, og bevar hændelses-ID og oprindelig måletid. | Den firmwareansvarlige. Aftal topic, beskedformat, QoS, retained-politik og hvordan en sensorfejl angives. |
| Pi-tjeneste → central API | Videresend gyldige observationer. Brug lokal SQLite til den aftalte håndtering af udfald og gensendelse. | Den webansvarlige. Aftal transport, autentificering, kvittering, dublethåndtering og hvilke data der vedligeholdes centralt. |

Første leverance kan afprøves med en syntetisk observation på et isoleret testnet. Følg samme hændelses-ID ved modtagelse og videresendelse. Afbryd forbindelsen til central API og kontrollér, at en observation, der gensendes efter genforbindelse, beholder ID og måletid. Gentag derefter med ESP32 og den valgte sensor. [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

En senere kommandovej til låsen kræver en autoriseret anmodning fra central API. Kø og gensendelse af telemetri må aldrig genafspille en oplåsningskommando. [Sikkerhedsgrundlag](../../docs/SECURITY.md) · [Trusselsmodel](../../docs/THREAT_MODEL.md)
