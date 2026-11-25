# Raspberry Pi og MQTT

Pi-tjenesten (#15) abonnerer på de aftalte MQTT-topics, validerer beskederne og gemmer dem i lokal SQLite. Et læsende FastAPI-API viser hændelser og seneste tilstand. Videresendelse til central API og låsekommandoer er ikke lavet endnu. Brokerkonfigurationen er endnu ikke dokumenteret i repositoryet.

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

## MQTT

Tjenesten lytter kun på disse topics under `udlaansskab/<skab>/`. Den abonnerer aldrig på `laas/kommando` eller andre kommandoer.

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

## Test

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

Testresultat 25-11-2026, kun med testdata og uden hardware. 28 unit- og API-tests bestod. Ende-til-ende-prøve på en udviklingsmaskine med lokal Mosquitto og beskeder fra `mosquitto_pub` i kameratjenestens format: hændelser blev gemt, en QoS 1-dublet og en gentaget retained status blev ikke gemt igen, ugyldig JSON blev afvist, `laas/kommando` blev ignoreret, og `backend/forbindelse` skiftede fra `online` til `offline` ved stop.

Samme dag på en test-Pi (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) mod dens lokale Mosquitto med `SKAB=testskab` og beskeder fra `mosquitto_pub`: installation via `requirements.txt` lykkedes, og `/health` viste 6 modtaget, 3 gemt, 2 dubletter og 1 afvist. Ikke afprøvet endnu: projektets Raspberry Pi 3, Arduino/ESP32 og den rigtige kameratjeneste.

| Forbindelse | Pi-tjenestens ansvar | Aftales med |
| --- | --- | --- |
| ESP32 → Mosquitto → Pi-tjeneste | Knyt MQTT-klientens identitet til det tilladte skab og topic. Validér observationen, og bevar hændelses-ID og oprindelig måletid. | Den firmwareansvarlige. Aftal topic, beskedformat, QoS, retained-politik og hvordan en sensorfejl angives. |
| Pi-tjeneste → central API | Videresend gyldige observationer. Brug lokal SQLite til den aftalte håndtering af udfald og gensendelse. | Den webansvarlige. Aftal transport, autentificering, kvittering, dublethåndtering og hvilke data der vedligeholdes centralt. |

Første leverance kan afprøves med en syntetisk observation på et isoleret testnet. Følg samme hændelses-ID ved modtagelse og videresendelse. Afbryd forbindelsen til central API og kontrollér, at en observation, der gensendes efter genforbindelse, beholder ID og måletid. Gentag derefter med ESP32 og den valgte sensor. [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

En senere kommandovej til låsen kræver en autoriseret anmodning fra central API. Kø og gensendelse af telemetri må aldrig genafspille en oplåsningskommando. [Sikkerhedsgrundlag](../../docs/SECURITY.md) · [Trusselsmodel](../../docs/THREAT_MODEL.md)
