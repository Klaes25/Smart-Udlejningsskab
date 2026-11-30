# Registreringsstationens API

RFID-stationen ved personalets arbejdsplads identificerer brikkens eksisterende
UID med RC522 og sender den over Wi-Fi og HTTPS. Skabets egen læser, Pi-tokenet
og skabets adgangsbeslutninger har deres egne grænser. En UID er en identifikator
og kan kopieres.

## Klargøring

1. Kør databaseopgraderingen til og med `0004_rfid_station`. Sæt
   `RFID_UID_SECRET` til en separat, tilfældig og vedvarende hemmelighed med
   mindst 32 tegn. Opbevar nøglen sammen med adgangsbeskyttede backups.
   En ny nøgle kræver en særskilt plan for eksisterende brikker og kvitteringer.
2. Udsted et særskilt token via ejerforbindelsen med
   `ops rfid-station-token enroller-01`. Kommandoens standardoutput indeholder
   tokenet én gang. Gem det i en fil med begrænsede rettigheder og brug det som
   `STATION_TOKEN` i stationens ignorerede `Secrets.h`. Gentagelse
   roterer tokenet. `ops rfid-station-revoke enroller-01` spærrer tokenet og
   annullerer uafsluttede jobs for stationen.
3. Sæt `API_BASE` til `https://<værtsnavn>/api` og installér den korrekte
   rod-CA i stationen. Brug samme origin i `BETTER_AUTH_URL`. Se
   [stationens klargøring](../RFID_Station_V3/README.md).

I dashboardet opretter administratoren låneren, vælger **Tilknyt nøglebrik til
den nye låner** og starter registreringen til stationen. Et job kan være aktivt
i højst 60 sekunder. Vis én brik ved den valgte station og vent på status
**Tilknyttet**. Administratoren kan annullere jobbet og administrere brikkens
status på samme side. Deaktivering af låneren eller den ansvarlige administrator
annullerer deres afventende jobs.

## Polling

`GET /api/rfid/stations/enroller-01/pending` kræver
`Authorization: Bearer <stationstoken>`. Ved et job returneres HTTP 200 med
stations-ID, session-ID og Unix-udløbstid i hele sekunder. Navne på låneren
vises i dashboardet. Stationen får en generisk tekst.

```json
{
  "status": "pending",
  "station_id": "enroller-01",
  "session_id": "8176fecb-1a68-4f41-b23e-93091614d113",
  "user_label": "Låner",
  "expires_at": 1796050860
}
```

Uden et aktuelt job returneres HTTP 204. Ukendt eller spærret token giver
401. En anden stations ID giver 403.

## Registrering

`POST /api/rfid/enrollment-sessions/<session_id>/scan` kræver samme token,
`Content-Type: application/json` og `Idempotency-Key` lig med `scan_id`.

```json
{
  "station_id": "enroller-01",
  "session_id": "8176fecb-1a68-4f41-b23e-93091614d113",
  "scan_id": "882ad8bf285bcafcae2debdad77bf479",
  "uid": "04:00:AB:CD"
}
```

UID er 4, 7 eller 10 hex-bytes med kolon og store bogstaver. En kvittering
gentager præcist de fire identitetsfelter og tilføjer følgende status.

| HTTP | Kvittering eller årsag |
| --- | --- |
| 200 | `"status":"linked"` efter gemt brik, auditpost og kvittering i samme transaktion. Et identisk genforsøg får samme svar, også efter jobudløb. |
| 409 | `"status":"rejected","final":true` for en allerede kendt brik eller et afsluttet job med en anden scanning. Genbrug af et scan-ID med andre data giver 409 uden endelig kvittering. |
| 410 | `"status":"rejected","final":true` for en ny scanning til et udløbet eller annulleret job. |
| 400, 413, 415 | Ugyldigt format eller uoverensstemmelse mellem URL, krop og idempotensnøgle, for stor body eller forkert medietype. |
| 401, 403 | Ugyldig stationstoken eller job, der ikke tilhører stationen. |
| 503 | Midlertidig serverfejl. Stationen bevarer den lokale scanning til genforsøg. |

PostgreSQL gemmer HMAC af UID, aldrig den rå værdi. Auditposten indeholder
aktør og mål, uden UID eller token. En tilbagekaldt brik forbliver i historikken
og kan kun genaktiveres eksplicit på samme låner. Klargøring over fysisk ESP32,
TLS-ingress og Wi-Fi kræver en fælles prøve før idriftsættelse.
