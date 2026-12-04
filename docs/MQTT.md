# MQTT-aftale

SmartLocker V3 bruger `locker/<locker_id>/…`. Eksemplerne bruger firmwarens standard-ID `01`. Beskeder har `schema: 3`, `locker_id` og `boot_id`. Mosquitto håndhæver login, TLS og adgang til det enkelte skabs topics. [Opsætning af firmware og Pi](MQTT-firmware.md)

| Topic under `locker/01/` | Retning | Retained | Betydning |
| --- | --- | --- | --- |
| `status` | ESP32 → Pi | Ja | `online` er boolesk. Brokerens Last Will sender `online: false`. |
| `state` | ESP32 → Pi | Ja | `door_known` og `door_closed` beskriver lågen. `lock_ready` beskriver låsestyringens parathed. |
| `climate` | ESP32 → Pi | Ja | `temp_c` og `humidity_pct` er tal. |
| `event` | ESP32 → Pi | Nej | Journalhændelse med `event_id`, `sequence` og `type`. |
| `event/ack` | Pi → ESP32 | Nej | Gentager hændelsens ID efter lokal journalføring. `stored: true`, `committed: false` og `cloud_synced: false` er en lokal kvittering. |

Firmware sender normalt med QoS 0. Last Will og Pi'ens journal-kvittering bruger QoS 1. Pi'en kvitterer igen for en identisk genudsendelse og afviser samme ID med ændrede data. En `session_confirmed` kræver et holdbart udlåns- eller afleveringscommit før kvittering og forbliver derfor i ESP32-journalen, indtil det forløb er implementeret.

Firmwaren har også `access/request`, `access/decision`, `capture/request`, `capture/done`, `session/result` og `recovery/resolve`. Disse forløb afventer en gateway med autorisation og kan ikke aktiveres via Pi'ens nuværende MQTT-rettigheder. Eksempelvis kan ingen konto skrive `locker/01/access/decision`.

## Beskeder

```text
locker/01/status  {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","online":true}
locker/01/state   {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","door_known":true,"door_closed":true,"lock_ready":true}
locker/01/climate {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","temp_c":22.4,"humidity_pct":55}
```

Pi'en gemmer og videresender telemetri med de oprindelige JSON-felter. I den eksisterende HTTPS-kuvert er `emne` suffikset (`status`, `state`, `climate`), og `skab` identificerer installationens token. Journalen ligger i lokal SQLite. For lågen bruges live `state` med samme `locker_id` og `boot_id` som seneste online-status. Ugyldig schema-version, forkert skab, forkert datatype og beskeder over 4 KB afvises. Pi'en videresender den første live-måling efter ændret ESP32-status, også hvis værdien er den samme. Under stabil forbindelse videresender den en uændret live-tilstand højst én gang pr. minut. Dashboardet viser en lågemåling i op til to minutter, hvis forbindelsen fortsat er online og målingen tilhører den aktuelle opstart.

## Lokale tjenester og historiske observationer

Kameratjenestens eksisterende `kamera/anmodning`, `kamera/resultat`, `pi/forbindelse` og backends `backend/forbindelse` bruger fortsat `udlaansskab/<skab>/…`. Kameraet læser lågen direkte fra SmartLocker V3 og behandler en manglende eller forældet måling som ukendt. Brokerens installations-ACL giver endnu ingen konto lov til at publicere `kamera/anmodning`.

Eksisterende `laage/status`, `laas/status` og `arduino/forbindelse` bevares i historikken. Låsestatus bruger en særskilt måling på `laas/status`. Den udledes aldrig af `lock_ready`.

[Pi-tjeneste](../services/local-api/README.md) · [Simulator](../services/arduino-sim/README.md)
