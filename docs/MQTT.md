# MQTT-aftale

SmartLocker V3 bruger `locker/<locker_id>/…`. Eksemplerne bruger firmwarens standard-ID `01`. Beskeder har `schema: 3`, `locker_id` og `boot_id`. Mosquitto håndhæver login, TLS og adgang til det enkelte skabs topics. [Opsætning af firmware og Pi](MQTT-firmware.md)

| Topic under `locker/01/` | Retning | Retained | Betydning |
| --- | --- | --- | --- |
| `status` | ESP32 → Pi | Ja | `online` er boolesk. Brokerens Last Will sender `online: false`. |
| `state` | ESP32 → Pi | Ja | `door_known` og `door_closed` beskriver lågen. `lock_ready` beskriver låsestyringens parathed. |
| `climate` | ESP32 → Pi | Ja i versionsstyret SmartLocker V3 | DHT22 med `temp_c`, `humidity_pct`, `sample_uptime_ms` og UTC-tid når den er tilgængelig. |
| `event` | ESP32 → Pi | Nej | Journalhændelse med `event_id`, `sequence` og `type`. |
| `event/ack` | Pi → ESP32 | Nej | Gentager hændelsens ID efter lokal journalføring. `stored: true`, `committed: false` og `cloud_synced: false` er en lokal kvittering. |

Firmware sender normalt med QoS 0. Last Will og Pi'ens journal-kvittering bruger QoS 1. Pi'en kvitterer igen for en identisk genudsendelse og afviser samme ID med ændrede data. En `session_confirmed` kræver et holdbart udlåns- eller afleveringscommit før kvittering og forbliver derfor i ESP32-journalen, indtil det forløb er implementeret.

Firmwaren har også `access/request`, `access/decision`, `capture/request`, `capture/done`, `session/result` og `recovery/resolve`. Disse forløb afventer en gateway med autorisation og kan ikke aktiveres via Pi'ens nuværende MQTT-rettigheder. Eksempelvis kan ingen konto skrive `locker/01/access/decision`.

## Beskeder

```text
locker/01/status  {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","online":true}
locker/01/state   {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","door_known":true,"door_closed":true,"lock_ready":true}
locker/01/climate {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","temp_c":22.4,"humidity_pct":43,"sample_uptime_ms":120000,"sample_unix_s":1796464800}
```

Pi'en gemmer og videresender telemetri med de oprindelige JSON-felter. I den eksisterende HTTPS-kuvert er `emne` suffikset (`status`, `state`, `climate`), og `skab` identificerer installationens token. Journalen ligger i lokal SQLite. For lågen bruges live `state` med samme `locker_id` og `boot_id` som seneste online-status. Ugyldig schema-version, forkert skab, forkert datatype og beskeder over 4 KB afvises. Pi'en videresender den første live-måling efter ændret ESP32-status, også hvis værdien er den samme. Under stabil forbindelse videresender den en uændret live-tilstand højst én gang pr. minut. Dashboardet viser en lågemåling i op til to minutter, hvis forbindelsen fortsat er online og målingen tilhører den aktuelle opstart.

## Klima og kontakt med central API

Det eksisterende `locker/<locker_id>/climate` er den fælles kontrakt for SmartLocker V3. `udlaansskab/<skab>/…` bruges fortsat til de lokale Pi-tjenester. Klimatopicets ACL giver kun skriveadgang til skabets ene konfigurerede ESP32-konto og læseadgang til `pi-local-api`.

DHT22 publicerer ca. hvert 30. sekund ved gyldig aflæsning. Temperaturen skal være mellem −40 og 80 °C, luftfugtigheden mellem 0 og 100 %. JSON-tal skal være endelige. En sensorfejl sender ingen ny måling. Pi ignorerer retained klima og tilstand ved abonnement. Ældre firmware, der publicerer klima med retain slået til, virker fortsat for beskeder leveret direkte til et aktivt abonnement. MQTT 3.1.1 markerer kun brokerens genafspilning som retained for abonnenten.

Pi kontrollerer schema, skabs-ID, måleområde og eventuel sensortid mod modtagetiden med en tolerance på 60 sekunder. Måle-id'et afledes af skab, boot-id og tilgængelige måletidsfelter. SQLite køer observationen med denne identitet. Azure validerer igen med tokenets installation og registrerede ESP32-id. Hvis UTC-tiden mangler i ældre schema 3-beskeder, anvendes Pi'ens modtagetid. Firmwaren kan synkronisere via Pi'ens NTP. Et angivet, fejlagtigt eller for gammelt tidsstempel bliver afvist.

Pi sender ca. hvert 30. sekund et separat HTTPS-heartbeat til det eksisterende `POST /api/pi/haendelser`. Eksemplet viser formatet. Afsenderen bruger sin aktuelle UTC-tid og et nyt UUID ved hvert heartbeat.

```json
{
  "skab": "skab1",
  "haendelser": [{
    "haendelse_uuid": "6f1c0c1e-2f9b-4c55-9d43-0e5a1b2c3d4e",
    "skab": "skab1",
    "emne": "pi/heartbeat",
    "data": {},
    "modtaget_utc": "2026-12-05T10:00:00Z"
  }]
}
```

Heartbeatet har samme skabstoken og kvitteringsformat som observationerne. Det sendes med aktuel tid uafhængigt af SQLite-køen, så gamle målinger under gensendelse ikke markerer Pi som online. Central API afviser heartbeats mere end 60 sekunder fra servertiden og begrænser accepterede fremtidige tider til modtagelsestidspunktet. Pi markeres offline efter 90 sekunder uden heartbeat. ESP32 bedømmes ud fra Last Will og live `state` fra den aktuelle opstart med 120 sekunders frist. Klimamålinger markeres som forældede efter 120 sekunder. Et skab uden den relevante observation vises med ukendt status.

## Lokale tjenester og historiske observationer

Kameratjenestens eksisterende `kamera/anmodning`, `kamera/resultat`, `pi/forbindelse` og backends `backend/forbindelse` bruger fortsat `udlaansskab/<skab>/…`. Kameraet læser lågen direkte fra SmartLocker V3 og behandler en manglende eller forældet måling som ukendt. Brokerens installations-ACL giver endnu ingen konto lov til at publicere `kamera/anmodning`.

Eksisterende `laage/status`, `laas/status` og `arduino/forbindelse` bevares i historikken og modtages som live-meldinger fra det aftalte skab. Kameraet kan bruge en frisk live-lågemåling fra den ældre aftale, indtil det har konstateret en schema 3-status. Den ældre aftale angiver intet klimatopic. Låsestatus kræver en separat, frisk måling på `laas/status` fra installationens faktiske låsepositionssensor. Feltet `lock_ready` beskriver alene styringens parathed. Pi ignorerer genafspillede retained låsemålinger. Hvis sensoren gentager samme position, videresender Pi en opdatering højst én gang pr. minut. Den aktuelle låsemåling har en frist på 120 sekunder.

[Pi-tjeneste](../services/local-api/README.md) · [Simulator](../services/arduino-sim/README.md)
