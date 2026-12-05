# Raspberry Pi og MQTT

Pi-tjenesten (#15) abonnerer på de aftalte MQTT-topics, validerer beskederne og gemmer dem i lokal SQLite. Et læsende FastAPI-API viser hændelser og seneste tilstand. Udbakken sender hændelser videre til central API over HTTPS, når `CENTRAL_API_URL` er sat. Webappen modtager dem på `POST /api/pi/haendelser` ([modtageren](#modtager-i-webappen)). Adressen i Azure og port 443 afventer aftale med den Azure-ansvarlige. Låsekommandoer er ikke lavet. Brokeropsætningen med login, ACL og TLS er beskrevet i [infra/raspberry-pi](../../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls).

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
| `SKAB` | `skab1` | Skabsnavn til central API og lokale `udlaansskab/<skab>/…`-topics. |
| `ESP32_LOCKER_ID` | `01` | Firmwarens ID i `locker/<id>/…`. Sættes af brokeropsætningen. |
| `LOCAL_API_DB` | `data/local_api.db` | SQLite-fil. Ignoreres af Git. |
| `LOCAL_API_MQTT` | `1` | `0` starter API'et uden MQTT (test). |
| `CENTRAL_API_URL` | – | Adresse hændelserne sendes til. Tom = ingen afsendelse, hændelserne venter i udbakken. Kræver `https://` (`http://` kun til localhost) og må ikke indeholde login eller query. |
| `CENTRAL_API_TOKEN` | – | Bearer-token til central API. Kræves sammen med `CENTRAL_API_URL`. Commit aldrig værdien. |
| `CENTRAL_API_CA_CERT` | – | Valgfrit CA-certifikat, hvis serveren ikke bruger et offentligt certifikat. |
| `VIDERESEND_INTERVAL` | `5` | Sekunder mellem forsøg på at tømme udbakken. |

## MQTT

Tjenesten lytter på `locker/<id>/status`, `state`, `climate` og `event`. Klima og lågetilstand fra brokerens retained-lager bruges ikke som nye målinger. Pi sender desuden et direkte HTTPS-heartbeat ca. hvert 30. sekund, når central API er konfigureret. Ved Pi-opdatering før en central API uden schema 3 sættes `CENTRAL_API_SCHEMA3=0`, så sensordata bliver i SQLite, mens tidligere aftalte hændelser fortsat sendes. Klima og tilstand følger den holdbare SQLite-udbakke med retry, og afsluttede poster for de to emner ryddes efter syv dage. Telemetri videresendes til central API med de oprindelige schema 3-felter. Hændelser på `event` journalføres lokalt. Brug de præcise formater og fejltilstande fra [MQTT-aftalen](../../docs/MQTT.md).

De lokale topics `kamera/resultat`, `pi/forbindelse` og `laas/status` bruger `udlaansskab/<skab>/…`. Tjenesten melder selv `backend/forbindelse` som ren tekst `online` eller `offline` med Last Will.

## API

| Endpoint | Svar |
| --- | --- |
| `GET /health` | Status for database og MQTT, plus tællere for modtagne, gemte, dublerede og afviste beskeder. `503` hvis noget fejler. |
| `GET /haendelser?antal=50` | Seneste hændelser, nyeste først (1-500). |
| `GET /tilstand` | Seneste gemte tilstandsværdier pr. emne. |

## Udbakke (videresendelse)

Alle observationer i udbakken får et fast `uuid` og står som ventende i udbakken (`local_api/udbakke.py`), indtil de er sendt til central API. Eksisterende databaser opgraderes automatisk ved start.

| Tilstand | Betydning |
| --- | --- |
| Ventende | Ikke sendt endnu, eller prøves igen efter en midlertidig fejl. Ventetid 5 s, 10 s, 20 s … op til 15 min (±20 %) |
| Sendt | Modtageren har kvitteret. Sendes aldrig igen |
| Afvist | Modtageren har afvist den permanent. Sendes ikke igen, og årsagen gemmes |

`/health` viser `udbakke` med antal ventende, sendte, afviste og med fejl, plus tidspunktet for den ældste ventende hændelse.

`/health` viser også `videresendelse`, som er `true`, når afsenderen kører.

### Afsender til central API

`local_api/afsender.py` sender op til 50 hændelser ad gangen i dette format, som webappen modtager:

```http
POST <CENTRAL_API_URL>
Authorization: Bearer <CENTRAL_API_TOKEN>
Content-Type: application/json

{"skab": "skab1", "haendelser": [
  {"haendelse_uuid": "…", "skab": "skab1", "emne": "state", "data": {"schema": 3, "locker_id": "01", "boot_id": "0123456789abcdef0123456789abcdef", "door_known": true, "door_closed": true}, "modtaget_utc": "2026-11-26T12:00:00+00:00"}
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

Modtageren skal fjerne dubletter på `haendelse_uuid`, fordi en hændelse kan blive sendt igen, hvis kvitteringen går tabt. Den falske modtager validerer ikke indholdet. Brug [webappens modtager](#modtager-i-webappen) til at afprøve validering og afvisninger. Kun observationer fra de topics, tjenesten lytter på, kan videresendes. Udbakken kan aldrig indeholde en låsekommando.

### Modtager i webappen

`apps/web/app/api/pi/haendelser/route.ts` og `apps/web/lib/pi-ingest.ts` tager imod portionerne og gemmer dem i PostgreSQL-tabellen `cabinet_observations`. Hvert skab har sit eget token. Webappen gemmer kun tokenets SHA-256, og tokenet afgør, hvilket skab hændelserne tilhører. Udsted tokenet med ejerforbindelsen:

```bash
# Udviklingsmiljø (Compose). Tokenet vises én gang og skal sættes som CENTRAL_API_TOKEN på Pi'en.
docker compose run --rm ops cabinet-token skab1 "Skab 1"
# Et nyt token til samme skab gør det gamle ugyldigt. Spær uden at udstede et nyt:
docker compose run --rm ops cabinet-revoke skab1
```

Gem tokenet i Pi'ens miljøfil, ikke i Git, shell-historik eller chat.

| Svar | Hvornår |
| --- | --- |
| `200` | Portionen er behandlet. Gyldige hændelser står i `modtaget`, også hvis de allerede var gemt. Ugyldige står i `afvist` med årsag. |
| `401` | Manglende, ukendt eller spærret token |
| `403` | `skab` i portionen er ikke tokenets skab |
| `400` / `413` / `415` | Ugyldig JSON, forkert ydre format, 0 eller over 50 hændelser, krop over 384 KB eller forkert `Content-Type` |
| `503` | Databasen kan ikke nås |

Kun `200` ændrer udbakken. Alle andre svar får Pi'en til at prøve igen senere uden at tabe hændelser.

| Afvisningsårsag | Betydning |
| --- | --- |
| `Ugyldigt format` | Manglende felt, ukendt emne (fx `laas/kommando`), uuid med store bogstaver eller ugyldigt tidspunkt |
| `Forkert skab` | Hændelsens `skab` er ikke tokenets skab |
| `Ugyldige data for emnet` | `data` matcher ikke [MQTT-aftalen](../../docs/MQTT.md) for emnet |
| `Data er for store` | `data` fylder over 4 KB |
| `Tidspunktet ligger i fremtiden` | `modtaget_utc` er mere end 5 minutter foran serverens ur |
| `Hændelses-id er brugt af et andet skab` | Samme uuid er allerede gemt for et andet skab |

Måletiden gemmes med Pi'ens mikrosekunder. `cabinets.last_observed_at` flyttes kun frem, så en sent leveret hændelse ikke ser nyere ud end den er. Webappens host-kontrol afviser forespørgsler, hvis `Host` ikke matcher `BETTER_AUTH_URL`. `CENTRAL_API_URL` skal derfor bruge samme værtsnavn.

## Test

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

Testresultat 25-11-2026, kun med testdata og uden hardware. 28 unit- og API-tests bestod. Ende-til-ende-prøve på en udviklingsmaskine med lokal Mosquitto og beskeder fra `mosquitto_pub` i kameratjenestens format: hændelser blev gemt, en QoS 1-dublet og en gentaget retained status blev ikke gemt igen, ugyldig JSON blev afvist, `laas/kommando` blev ignoreret, og `backend/forbindelse` skiftede fra `online` til `offline` ved stop.

Samme dag på en test-Pi (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) mod dens lokale Mosquitto med `SKAB=testskab` og beskeder fra `mosquitto_pub`: installation via `requirements.txt` lykkedes, og `/health` viste 6 modtaget, 3 gemt, 2 dubletter og 1 afvist. Ikke afprøvet endnu: projektets Raspberry Pi 3, Arduino/ESP32 og den rigtige kameratjeneste.

Testresultat 27-11-2026 for afsenderen, kun med testdata og uden hardware. 78 tests bestod, heraf 36 nye for afsender, kvittering, konfiguration og ende til ende mod den falske modtager i processen. Ende-til-ende-prøve på en udviklingsmaskine med midlertidig Mosquitto, Pi-tjenesten og den falske modtager som separate processer over HTTP på loopback: to hændelser fra `mosquitto_pub` blev sendt og kvitteret. Med modtageren i tilstand `nede` blev en ny hændelse liggende med `HTTP 503` og ét forsøg. Efter skift til `ok` blev den sendt ved næste forsøg 5 sekunder senere. Alle tre hændelser kom frem med samme uuid og måletid som i SQLite og uden dubletter. Tokenet optrådte ikke i nogen log. Ikke afprøvet endnu: HTTPS mod en rigtig server og Kalles central API, som ikke findes endnu.

Samme dag på test-Pi'en (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) med testdata, Pi'ens egen Mosquitto, `SKAB=testskab` og den falske modtager på loopback: 78 tests bestod. Hændelser fra `mosquitto_pub` blev sendt og kvitteret. Med modtageren i tilstand `nede` blev en hændelse liggende og blev sendt ved næste forsøg efter skift til `ok`. I tilstand `afvis_kamera` blev kun kamerahændelsen markeret som afvist med årsag. Forkert token gav `401`. Alle modtagne hændelser kom frem med samme uuid og måletid som i SQLite og uden dubletter, og tokenet optrådte ikke i nogen log. En gammel retained `laas/status` på brokeren blev modtaget og videresendt som forventet. Ikke afprøvet: HTTPS, Pi-tjenesten under systemd og projektets Raspberry Pi 3.

Testresultat 28-11-2026 for afsenderen mod webappens modtager, kun med testdata og uden hardware. På en udviklingsmaskine kørte webappen (`next dev`) mod en midlertidig PostgreSQL 17-container på loopback med runtime-rollen, Pi-tjenesten med `SKAB=testskab` og en midlertidig Mosquitto som separate processer over HTTP på loopback. Tokenet blev udstedt med `ops cabinet-token`. Fire hændelser fra `mosquitto_pub` (låge to gange, `arduino/forbindelse` og `kamera/resultat`) blev sendt og kvitteret og stod i PostgreSQL med samme uuid som i SQLite. Med databasen sat på pause fik en ny hændelse `HTTP 503` og blev liggende. Efter genstart blev den sendt ved næste forsøg med samme uuid og måletid ned til mikrosekunder. Fem hændelser gav fem rækker uden dubletter. Uden token og med forkert token gav `401`, forkert `Host` gav `400`, et andet skab i portionen gav `403`, og en `laas/kommando` blev afvist med `Ugyldigt format` og ikke gemt. Tokenet optrådte ikke i webappens eller Pi-tjenestens log. Ikke afprøvet: HTTPS, Azure, test-Pi'en mod webappen og projektets Raspberry Pi 3.

Testresultat 01-12-2026 kl. 16:56 for internetudfald mod webappen i Azure, kun med testdata og uden ESP32. Pi-tjenesten kørte på test-Pi'en (Raspberry Pi, Ubuntu 26.04, aarch64, Python 3.14) med `SKAB=skab1`, en midlertidig Mosquitto på loopback og beskeder fra `mosquitto_pub`. Den sendte over HTTPS til `https://skab-dash.swedencentral.cloudapp.azure.com:8443/api/pi/haendelser` gennem en lokal CONNECT-proxy. Udfaldet blev simuleret ved at stoppe proxyen, så Pi-tjenesten ikke kunne få forbindelse. Forløbet står i [`tools/udfaldstest/`](tools/udfaldstest/udfaldstest.sh).

| Trin | Resultat |
| --- | --- |
| T1 Normal drift, 2 hændelser | Begge sendt og kvitteret inden for 1 s. |
| T2 Udfald, 3 hændelser | Alle 3 gemt lokalt og ventende. Pi-tjenesten svarede fortsat `ok`. Loggen viste tre mislykkede forsøg med stigende ventetid. |
| T3 Genstart under udfaldet | De 3 hændelser og antallet af forsøg var bevaret i SQLite efter genstart. |
| T4 Forbindelsen genoprettet | De 3 hændelser blev sendt og kvitteret efter 22-23 s, uden manuel handling. 5 sendt, 0 ventende, 0 afvist. |
| T5 Gensendelse af leveret hændelse | Webappen kvitterede igen for samme uuid uden afvisning. |

Tokenet optrådte ikke i nogen log. Testen blev kørt to gange med samme resultat, og et tidligere forsøg stoppede efter T1 på grund af en fejl i testscriptet. Webappen gemmer hændelser med uuid som nøgle og ignorerer dubletter, men antallet af rækker i Azure-databasen er ikke kontrolleret, fordi testen ikke har adgang til den. Et rigtigt netudfald (Wi-Fi eller hotspot væk), hvor forbindelsen hænger i stedet for at blive afvist, er ikke afprøvet. Ikke afprøvet: projektets Raspberry Pi 3, ESP32 og Pi-tjenesten under systemd.

| Forbindelse | Pi-tjenestens ansvar | Aftales med |
| --- | --- | --- |
| ESP32 → Mosquitto → Pi-tjeneste | Knyt MQTT-klientens identitet til det tilladte skab og topic. Validér observationen, og bevar hændelses-ID og oprindelig måletid. | Den firmwareansvarlige. Aftal topic, beskedformat, QoS, retained-politik og hvordan en sensorfejl angives. |
| Pi-tjeneste → central API | Videresend gyldige observationer. Brug lokal SQLite til den aftalte håndtering af udfald og gensendelse. | Den webansvarlige. Aftal transport, autentificering, kvittering, dublethåndtering og hvilke data der vedligeholdes centralt. |

Første leverance kan afprøves med en syntetisk observation på et isoleret testnet. Følg samme hændelses-ID ved modtagelse og videresendelse. Afbryd forbindelsen til central API og kontrollér, at en observation, der gensendes efter genforbindelse, beholder ID og måletid. Gentag derefter med ESP32 og den valgte sensor. [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

En senere kommandovej til låsen kræver en autoriseret anmodning fra central API. Kø og gensendelse af telemetri må aldrig genafspille en oplåsningskommando. [Sikkerhedsgrundlag](../../docs/SECURITY.md) · [Trusselsmodel](../../docs/THREAT_MODEL.md)

## V3-skabsstyring

Slå først `CABINET_CONTROL=1` til efter en godkendt Azure-opdatering.
Pi bruger samme HTTPS-token og den eksisterende SQLite-journal.
[Beskeder, backup og opdatering til Rinus](../../docs/CABINET_INTEGRATION.md)
