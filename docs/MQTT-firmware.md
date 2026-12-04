# SmartLocker V3 på Raspberry Pi

Den fælles MQTT-struktur følger firmwaren under `locker/<locker_id>/` med JSON-schema 3. I Git beskrev #79 forskellen mellem firmwaren og Pi'ens daværende topics under `udlaansskab/skab1/`. Pi'ens skabsnavn `skab1` bruges stadig til det eksisterende MQTT-flow for kameratjenesten og som identitet for skabets token i central API. Firmwarens `locker_id` er som standard `01`. [MQTT-aftale](MQTT.md)

## Login og forbindelse

Pi'en laver sit eget Wi-Fi til skabet med den faste adresse `10.0.0.1` ([opsætning af Pi'en](../infra/raspberry-pi/OPSAETNING.md)). Værdierne til `Secrets.h` gives af den, der sætter Pi'en op. Login og password står på Pi'en i `/etc/udlaansskab/esp32-skab1.txt`, og CA-certifikatet er `/etc/mosquitto/certs/ca.crt`.

| `Secrets.h` | Værdi | Bemærkning |
| --- | --- | --- |
| `WIFI_SSID`, `WIFI_PASSWORD` | `Udlaansskab-skab1` og passwordet | Pi'ens eget Wi-Fi, kun 2,4 GHz og WPA2 |
| `MQTT_HOST` | `10.0.0.1` | Skal stå i Pi'ens certifikat, ellers afvises TLS. Et `.local`-navn kræver, at firmwaren er bygget med mDNS-opslag (`CONFIG_LWIP_DNS_SUPPORT_MDNS_QUERIES`), og at nettet tillader mDNS. |
| `MQTT_PORT` | `8883` | Kun TLS. Port 1883 er kun til tjenester på selve Pi'en. |
| `MQTT_USERNAME` | `esp32-skab1` | Skabelonen siger `locker-01`. Det skal ændres. |
| `MQTT_PASSWORD` | Fra `esp32-skab1.txt` | Hemmeligt. Gives direkte, aldrig i chat eller Git. |
| `MQTT_CA_CERT` | Indholdet af `ca.crt` | Offentligt. Hele teksten fra `BEGIN` til `END CERTIFICATE`. |
| `MQTT_USE_TLS` | `true` | |
| `NTP_SERVER1`, `NTP_SERVER2` | `10.0.0.1` | Skabsnettet har ikke adgang til internettet, så tiden kommer fra Pi'en. |

ESP32'en stoler på CA-certifikatet, ikke på den enkelte Pi. Så længe CA'en ikke fornyes, virker `ca.crt` og login også efter en flytning til en anden Pi.

## Opdatering af en eksisterende installation

1. Kør migration `0004_esp32_observations` i PostgreSQL og opdater central API og dashboard sammen.
2. Opdater Pi-tjenesterne og kør `infra/raspberry-pi/opsaet-mosquitto.sh` med installationens nuværende navn, IP og skabsnavn. Scriptet genbruger brugere og certifikater. Ved et andet firmware-ID angives `--esp32-id` med præcis samme værdi som `Config::Locker::ID`.
3. Kør `infra/raspberry-pi/install.sh` igen med installationens eksisterende valg for kameraet, så systemd-enhederne indlæser den genererede `esp32-mqtt.env`.

[Pi-opsætning](../infra/raspberry-pi/OPSAETNING.md)
