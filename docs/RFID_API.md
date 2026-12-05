# RFID-registreringsstationens API

Stationen ved personalets arbejdsplads læser brikkens UID med RC522 og sender
den over HTTPS. Dashboardet forbinder brikken med en eksisterende aktiv
lånerkonto. En UID kan kopieres og fungerer kun som identifikator. Fysisk
adgang og skabets egen læser bruger deres egne integrationsgrænser.

## Kontrakt med ESP32

Brug `API_BASE` med `/api` og uden afsluttende skråstreg. Begge endpoints
kræver `Authorization: Bearer <stationstoken>` og returnerer
`Cache-Control: private, no-store`. Tokens udstedes separat pr. station.

### Hent afventende registrering

`GET /api/rfid/stations/enroller-01/pending`

Svaret er HTTP 204 med tom krop, når der ikke findes en gyldig, afventende
registrering. Et job giver HTTP 200.

```json
{
  "status": "pending",
  "station_id": "enroller-01",
  "session_id": "8176fecb-1a68-4f41-b23e-93091614d113",
  "user_label": "Valgt bruger",
  "expires_at": 1796212860
}
```

Udløbet beregnes ud fra PostgreSQL-uret, er højst 60 sekunder efter oprettelse
og sendes i hele Unix-sekunder. Firmware afviser job uden for sit eget
60-sekunders vindue, så både server og station skal have synkroniserede ure.
Den faste label fylder 12 UTF-8-bytes og indeholder ingen kontroltegn.
Lånerens navn vises i det autoriserede dashboard.

### Indsend en scanning

`POST /api/rfid/enrollment-sessions/<session_id>/scan` kræver
`Content-Type: application/json` og `Idempotency-Key` lig med `scan_id`.
Anmodninger begrænses til 1.024 bytes og præcis de viste felter.

```json
{
  "station_id": "enroller-01",
  "session_id": "8176fecb-1a68-4f41-b23e-93091614d113",
  "scan_id": "0123456789abcdef0123456789abcdef",
  "uid": "AA:BB:CC:DD"
}
```

Stations-ID er 1–32 tegn. Sessions-ID er 1–64 tegn. Begge bruger ASCII
bogstaver, cifre, underscore og bindestreg. Backend udsteder sessioner som
UUID. Scan-ID er præcis 32 hextegn med små bogstaver. UID er præcis 4, 7 eller
10 bytes skrevet som hex med store bogstaver og kolon. URL, anmodningskrop og
stationens identitet skal stemme overens. Felterne `captured_at` og
`expires_at` hører til stationens lokale NVS-record. Modtagelsestidspunktet i
backend afgør, om en scanning uden tidligere kvittering kom frem i tide.

En registrering committer brik, afsluttet job, scan-kvittering og auditpost i
én transaktion. Derefter svarer API'et HTTP 200.

```json
{
  "status": "linked",
  "station_id": "enroller-01",
  "session_id": "8176fecb-1a68-4f41-b23e-93091614d113",
  "scan_id": "0123456789abcdef0123456789abcdef",
  "uid": "AA:BB:CC:DD"
}
```

En endelig afvisning gemmes sammen med sin auditpost før svaret. Eksempel med
HTTP 410 for en separat registrering, der nåede at udløbe.

```json
{
  "status": "rejected",
  "final": true,
  "station_id": "enroller-01",
  "session_id": "6f3356d3-e2f0-49ba-866b-a211cd61cbd1",
  "scan_id": "1123456789abcdef0123456789abcdef",
  "uid": "AA:BB:CC:DD",
  "reason": "session_expired"
}
```

| HTTP | Betydning |
| --- | --- |
| 200 | Afventende job ved GET. Gemt tilknytning ved POST. Firmwaren accepterer også 201 for en matchende `linked`-kvittering. Backend bruger 200. |
| 204 | Ingen afventende, gyldig registrering. |
| 400, 413, 415 | Ugyldigt format eller idempotensheader, for stor krop eller forkert medietype. Tomt svar. |
| 401 | Manglende, ukendt eller spærret stationstoken. Tomt svar. |
| 403 | Stationens identitet stemmer ikke med URL, krop eller session. En ukendt session besvares også med 403. Tomt svar. |
| 409 | Gemt endelig afvisning med `session_completed`, `card_unavailable` eller `user_has_card`. Genbrug af et scan-ID med ændret UID eller session får tomt 409-svar. |
| 410 | Gemt endelig afvisning med `session_expired`, `session_cancelled` eller `user_inactive`. |
| 429 | Proceslokal trafikgrænse ramt. Tomt svar med `Retry-After` i sekunder. |
| 503 | Midlertidig databasefejl eller ugyldig serverkonfiguration. Tomt svar. Stationen beholder scanningen i NVS til genforsøg. |

Stationen afslutter kun en scanning ved 200/201 med en matchende
`linked`-kvittering eller 409/410 med en matchende `rejected`-kvittering og
`final: true`. Efter autentificering kontrolleres scan-ID'et før sessionens
status og udløb. En identisk gensendelse returnerer oprindelig HTTP-status og
kvittering efter både udløb og annullering. Et scan-ID fra en anden station
giver 403. Identitetsfejl og ugyldige anmodninger skaber aldrig kvitteringer.
Et tomt 409 får stationen til at pause den uafklarede scanning. Behold NVS og
undersøg station, session og scan-ID i auditloggen.

PostgreSQL gemmer HMAC-SHA-256 af den kanoniske UID. Kvitteringen gengiver
UID'en fra den verificerede anmodning, så backend kan bekræfte den uden at
gemme rå UID. En UID har højst én reservation, også efter karantæne eller
tilbagekaldelse. Testtilstand giver administratoren mulighed for at frigive
reservationen. Auditloggen indeholder aktør, handling og
korrelations-ID'er. Tokens, rå UID og lånernavne indgår ikke i hændelserne.

De to RFID-ruter deler et ét minuts vindue pr. webproces. Grænserne er 90
anmodninger pr. formgyldigt token, 1.200 formgyldige autentificeringsforsøg i
alt og 120 anmodninger uden et formgyldigt token. Stationens polling bruger
cirka 30 anmodninger pr. minut. Brug ingresskontrol for samlet begrænsning
på tværs af processer, hvis implementeringen skaleres.

## Testtilstand i dashboardet

Sæt `RFID_TEST_MODE=true` i webtjenestens Compose-miljø, og genskab
webcontaineren, når migration `0007_rfid_test_mode` er anvendt. Flaget er
som standard `false`. Under **Brugere → Administrér nøglebrik** får en aktiv
administrator følgende handlinger for tilbagekaldte, reserverede brikker.

- **Genaktivér** ændrer den eksisterende tilknytning til **Aktiv**. Låneren
  skal være aktiv og uden en anden aktiv brik eller brik i karantæne.
- **Genregistrér** viser brikken som **Frigivet** og åbner dens UID for en ny
  tilknytning. Vælg den ønskede låner, start en ny registrering, og scan
  brikken ved stationen inden fristen.

Begge ændringer journalføres med administrator, låner og brik-ID. Tidligere
tilknytninger og scan-kvitteringer bevares. Et genforsøg med et gammelt
scan-ID giver den oprindelige kvittering. Sæt flaget til `false` og genskab
webcontaineren for at lukke testhandlingerne. Allerede udførte ændringer
bevares i databasen.

## Klargøring og tokenhåndtering

Sæt `RFID_UID_SECRET` til en tilfældigt genereret, vedvarende serverhemmelighed
på mindst 32 tegn, fx fra `openssl rand -hex 32`. Brug samme værdi på alle
webinstanser for den samme database. Opbevar den sammen med de beskyttede
driftssecrets til backup. Første scan-kvittering binder databasen til nøglens
fingeraftryk. En forkert nøgle afvises. Planlæg særskilt datamigrering før en
ændring af nøglen. Gendannelse af gamle data kræver den oprindelige nøgle.

Brug ejerforbindelsen via Compose. Udsted og roter til en adgangsbeskyttet
fil. Backend gemmer kun SHA-256 af den tilfældige 256-bit tokenværdi, og
Compose gemmer ikke ops-containerens output i Docker-loggen.

```bash
umask 077
token_file=$(mktemp "$HOME/.config/skab/enroller-01.XXXXXX")
docker compose run --rm --no-deps -T ops rfid-station-token enroller-01 > "$token_file"
# Til rotation anvendes en ny fil og følgende kommando.
rotated_token_file=$(mktemp "$HOME/.config/skab/enroller-01.XXXXXX")
docker compose run --rm --no-deps -T ops rfid-station-rotate enroller-01 > "$rotated_token_file"
docker compose run --rm --no-deps -T ops rfid-station-revoke enroller-01
```

Kør tokenkommandoerne individuelt efter behov. Rotation spærrer det gamle
token straks og bevarer afventende jobs og kvitteringer. Spærring annullerer
afventende registreringer. Udstedelse kan efter spærring aktivere samme station
med et nyt token. Overfør den aktuelle værdi til `STATION_TOKEN` i stationens
ignorerede `Secrets.h`. Giv aldrig tokenet til en browser, repository eller
log. [Stationens klargøring](../firmware/esp32/RFID_Station_V3/README.md)

## Azure-udrulning efter godkendelse

Den 2. december 2026 svarede dashboardet på
`https://skab-dash.swedencentral.cloudapp.azure.com:8443/` med HTTP 200.
Caddy tog imod TLS på port 8443 og videresendte til web på
`127.0.0.1:3301`. Det serverede certifikat var udstedt af Let's Encrypt.
Bekræft den aktuelle Caddy-konfiguration, DNS, certifikatkæde, firewall og
rute fra stationens net ved udrulning. Stationens `API_BASE` skal her være
`https://skab-dash.swedencentral.cloudapp.azure.com:8443/api`, og dens
`API_ROOT_CA` skal matche den verificerede certifikatkæde.
`BETTER_AUTH_URL` bruger samme HTTPS-origin uden `/api`. De eksterne
adresser og CA'er konfigureres ved drift.

Brug den eksisterende Compose-projektidentitet, miljøfil og eventuelle
overrides for Azure. Eksemplet køres fra den godkendte kildekodes rod.
Sæt `SKAB_PROJECT`, `SKAB_ENV_FILE` og `SKAB_OVERRIDE_FILE` til de
eksisterende driftsværdier. Sæt det nye `WEB_IMAGE` og
`RFID_UID_SECRET` i den beskyttede miljøfil. Registrér det tidligere
image-tag til rollback. Bekræft, at PostgreSQL ikke har en publiceret port.

```bash
compose=(docker compose --project-name "$SKAB_PROJECT" --env-file "$SKAB_ENV_FILE" \
  -f compose.yaml -f "$SKAB_OVERRIDE_FILE")
"${compose[@]}" config --quiet
"${compose[@]}" build web

umask 077
backup=$(mktemp "$HOME/.config/skab/pre-rfid.XXXXXX")
"${compose[@]}" exec -T db pg_dump -U skab_owner -d skab -Fc > "$backup"
test -s "$backup"
"${compose[@]}" exec -T db pg_restore --list < "$backup" > /dev/null

"${compose[@]}" run --rm --no-deps -T ops migrate
"${compose[@]}" up -d --no-deps --no-build web
"${compose[@]}" ps
```

Verificér login og HTTP 401 ved et kald uden token til den nye RFID-rute.
Provisionér stationen i et kontrolleret miljø og gennemfør prøven nedenfor.
Migration `0006_rfid_station` er additiv og følger `0005_cabinet_monitoring`. [Staging og migrationskontrol](AZURE_STAGED_ROLLOUT.md) Ved rollback standses RFID ved at spærre de udstedte
stationstokens med det nye ops-image. Genstart derefter det tidligere
webimage mod samme database og bevar RFID-tabellerne og UID-nøglen.
Driftsbeslutningen skal tage højde for nye `rfid_*`-audittyper i en ældre
webversion. Test rollback og gendannelse på en separat instans før drift.
En gendannelse fra et ældre backup-tidspunkt kan miste kvitteringer, som en
station allerede har modtaget. Afstem stationernes NVS med databasen før
genåbning. [Databasedrift og gendannelse](DATABASE.md)

## Fysisk integrationstest

1. Brug isoleret PostgreSQL og en godkendt HTTPS-testorigin, to testlånere
   og testbrikker. Sæt stationens ID i `Config.h`. Provisionér stationens
   token, Wi-Fi, NTP, API-base og verificeret rod-CA i den lokale `Secrets.h`.
2. Start ESP32 og kontrollér i den serielle konsol, at RC522, Wi-Fi, NTP og
   TLS er klar. Verificér at polling uden job giver 204.
3. Log ind som administrator. Åbn testlåneren under **Brugere**, vælg
   **Administrér nøglebrik**, vælg stationen og tryk **Start brikregistrering**.
   Se nedtællingen. Hold læseren fri,
   indtil konsollen melder klar, og vis én brik. Se **Tilknyttet** og **Aktiv**
   i dashboardet, derefter en bekræftet kvittering på stationen og én
   tilhørende auditpost med samme session og scan-ID.
4. Afbryd i en isoleret prøve svaret efter backend-commit, fx med en
   kontrolleret testproxy. Genstart ESP32, uden at rydde NVS, og bring
   forbindelsen tilbage. Kontrollér samme scan-ID, også efter sessionens
   udløb, og samme tilknytning med én post i brik- og auditloggen.
5. Gentag med en session, der udløber, og en der annulleres før scan når
   backend. Bekræft 410 med korrekt grund og fravær af en ny brik. Prøv den
   første brik på en anden låner og igen efter karantæne og tilbagekaldelse.
   Bekræft 409 og uændret ejer. Afprøv tokenrotation og spærring med
   kontrolleret genstart, efter stationens uafklarede NVS-scan er afstemt.
6. Registrér firmwareversion, webrevision, miljø og observerede resultater.
   Sammenhold stationens session- og scan-ID med auditposten. Undlad at gemme
   rå UID eller token i testrapporten. Hold det fysiske skab ude af prøven.
