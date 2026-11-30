# Smart-Udlejningsskab
Intelligent udlejningsskab med appbaseret adgangskontrol, ESP32, Raspberry Pi, MQTT, lokal database og Azure-integration. Udviklet som tværfagligt eksamensprojekt inden for netværksteknologi og indlejrede systemer.

## Delsystemer

| Mappe | Indhold |
|---|---|
| [`raspberry_pi/`](raspberry_pi/README.md) | Billedgenkendelse ved aflevering (kamera, ML-model, lokal lagring, MQTT) |

## RFID-registreringsstation

Personale kan oprette en låner, vælge en RFID-station og knytte en brik til
kontoen i dashboardet. ESP32-stationen henter jobbet og sender brikkens UID til
webappen over HTTPS. Følg [klargøring og API-kontrakt](docs/RFID_API.md) for
databaseopgradering, stationsnøgle og afprøvning.
