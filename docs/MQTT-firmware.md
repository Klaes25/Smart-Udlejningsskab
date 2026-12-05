# SmartLocker V3 på Raspberry Pi

Den installerede binær kan først identificeres ved den fysiske prøve. Den versionsstyrede SmartLocker V3 fra `5456a3a` sender schema 3 over MQTT 3.1.1. Den sender `locker/01/status` som retained JSON og Last Will, `locker/01/state` ved ændring og periodisk og `locker/01/climate` ca. hvert 30. sekund ved gyldig DHT22-aflæsning. Klima sendes med retain og indeholder `temp_c`, `humidity_pct`, `sample_uptime_ms` og eventuelt `sample_unix_s`. Pi accepterer direkte leveringer fra denne firmware og afviser brokerens retained genafspilning som ny måling. [Aftale og beskedeksempler](MQTT.md)

Den ældre aftale under `udlaansskab/<skab>/…` definerer låge, særskilt låseposition, forbindelsesstatus og kamerabeskeder. Der findes ingen dokumenteret klimabesked for den aftale. Pi understøtter dens live-sensormeldinger med eksakte, skabsafgrænsede topics. SmartLocker V3 med schema 3 har forrang ved visning. En firmware, der kun bruger den ældre aftale, leverer derfor ingen klimahistorik. Retained genafspilning genopfrisker ingen af de fysiske visninger.

## Azure udrulles selvstændigt

1. Tag databasebackup. Kør migrationerne til og med `0006_rfid_station` som databaseejer og udrul API og dashboard sammen i det godkendte testmiljø. Brug samme runtime-rolle og HTTPS-konfiguration. Bevar skabstokens.
2. Sæt `cabinets.esp32_locker_id` med ejerrollen for et skab, der bruger et andet firmware-ID end `01`. Det skal matche det registrerede `ESP32_LOCKER_ID` på Pi. Pi'ens skabsslug og firmware-ID er særskilte identiteter.
3. Verificér administratoradgang, ændring af klimagrænser og auditlog med ESP32 frakoblet eller endnu uden nye observationer. Skabe uden observationer viser ukendt status og tom historik. Eksisterende validerede observationer er tilgængelige efter migrationen.
4. Planlæg ejerskriptet `prune-monitoring` ifølge databasevejledningen. Ved rollback kan den gamle webversion køre med den additive migration på plads. [Database og retention](DATABASE.md)

## Raspberry Pi udrulles selvstændigt

1. Sikkerhedskopiér den eksisterende SQLite-fil, brokerkonfiguration, passwordfil og certifikatmateriale. Bekræft enhedens eksisterende brokeradresse, TLS-port, skabsnavn, MQTT-bruger og firmware-ID uden at kopiere hemmeligheder til logs eller Git. Behold samme DNS/IP/SAN, port, CA, login og Wi-Fi. Kontrollér Pi'ens NTP til ESP32 og den centrale HTTPS-CA. En fysisk ESP32, der kun er konfigureret til plaintext eller mangler en gyldig credential, kan først integreres, når den kan konfigureres sikkert.
2. Opdatér Pi-koden og brokerens ACL med `infra/raspberry-pi/opsaet-mosquitto.sh` og installationens eksisterende parametre. Brug `--esp32-id` for afvigende firmware-ID. Hvis enheden bruger den eksisterende konto `locker-<id>` fra firmwareprofilen, angives `--behold-locker-login`. Scriptet kræver, at kontoen allerede findes og bevarer dens password. Standardkontoen `esp32-<skab>` genbruges også, hvis den findes. Behold eksisterende CA og servercertifikat under udrulningen.
3. Inden Pi startes mod en central API uden migrationerne 0004/0005, sæt `CENTRAL_API_SCHEMA3=0` i den beskyttede `central-api.env`. Kameraresultater og tidligere aftalte observationer sendes videre. Schema 3-observationer venter i SQLite. Skift til `1` og genstart local-api efter Azure-opdateringen for at tømme køen og aktivere heartbeat. En central API med 0004 kan fortsat modtage schema 3, mens heartbeat først vises efter 0005.
4. Kør installationen med de eksisterende valg for systemd og kamera. Behold SQLite-filen. Kontrollér rapporteret Pi-heartbeat og efterfølgende aktuelle MQTT-observationer. Ved tilbageførsel bruges den tidligere Pi-version, brokerkonfiguration og eksisterende filer. [Pi-opsætning](../infra/raspberry-pi/OPSAETNING.md)

Kommandoer for den eksisterende Azure-staging og en selvstændig Pi-opdatering står i de to godkendelsesrunbooks. [Azure-staging](AZURE_STAGED_ROLLOUT.md) · [Kopiérbar Pi-opdatering til Rinus](Pi_UPDATE_RINUS.md)

## Fysisk accept med installeret firmware

- [ ] Bekræft firmwareprofil, broker-ID og TLS-login, og registrér hvilke topics ESP32 faktisk publicerer.
- [ ] Afbryd og genforbind Pi's MQTT-abonnement. En retained historisk klimabesked skaber ingen frisk måling. Afvent en live-måling.
- [ ] Sammenlign DHT22 med en fysisk reference, hvis den installerede firmware publicerer klima. Bekræft låge åben/lukket og eventuel fysisk positionssensor for låsen.
- [ ] Afbryd ESP32 og Pi-uplink separat. Kontrollér 120 sekunder for ESP32 og klima samt 90 sekunder for Pi, efterfulgt af automatisk genopretning.
- [ ] Afbryd uplink, mens ESP32 fortsat måler. Kontrollér, at SQLite-observationer når historikken efter genforbindelse med samme identitet og tid.
- [ ] Kontrollér de allerede godkendte RFID-, kamera-, låse- og udlånsforløb. Test, at klimaalarmer alene opdaterer dashboard og auditlog.
