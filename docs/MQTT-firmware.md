# MQTT-topics: ESP32-firmware og Raspberry Pi

**2. december 2026 · sammenligning til den firmwareansvarlige**

ESP32-firmwaren og Raspberry Pi'en bruger i dag to forskellige MQTT-protokoller, så de kan ikke tale sammen, selv med det rigtige login. Firmwaren sender og lytter på `locker/01/...` med engelske topics og sin egen beskedtype (`schema: 3`). Pi'en følger gruppens [MQTT-aftale](MQTT.md) med `udlaansskab/skab1/...`, og Mosquittos ACL tillader kun ESP32'en de topics.

Vi skal blive enige om én fælles protokol, før vi tester ESP32 og Pi sammen. Afsnittene herunder viser forskellene topic for topic og et forslag til, hvordan vi kommer videre.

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

## Hvad Pi'en forventer

Mosquitto giver kun brugeren `esp32-skab1` adgang til fem topics, alle under `udlaansskab/skab1/`. Alt andet afvises af brokeren (deny-by-default). Pi-tjenesten gemmer kun beskeder, der passer præcist til formatet.

| Topic | ESP32 må | Retained | Indhold | Status i aftalen |
| --- | --- | --- | --- | --- |
| `laage/status` | Sende | Ja | `{"lukket": true}` | Aftalt. Pi-tjenesten og kameraet bruger den. |
| `laas/status` | Sende | Ja | `{"laast": true}` | Topic aftalt, feltnavnet `laast` er et forslag. |
| `arduino/forbindelse` | Sende | Ja | Ren tekst `online` / `offline` | Aftalt. Brug den som Last Will med `offline`. |
| `laas/svar` | Sende | Nej | `{"kommando_id": "k1", "resultat": "udfoert", "aarsag": null}` | Forslag. |
| `laas/kommando` | Læse | Aldrig | `{"kommando": "aabn", "kommando_id": "k1", "tidspunkt": "…"}` | Aftalt, men ingen må sende den endnu. |

Alle beskeder sendes med QoS 1. `adgang/anmodning` og `adgang/svar` (RFID og PIN) står i aftalen, men formatet mangler (#17), og ESP32'en har endnu ikke adgang til dem i ACL'en.

## Hvad firmwaren bruger i dag

Ingen af firmwarens 11 topics er tilladt i Pi'ens ACL, og Pi-tjenesten lytter ikke på nogen af dem. Alle beskeder fra firmwaren har felterne `schema: 3`, `locker_id: "01"` og `boot_id`, som Pi'en ikke kender.

| Firmwarens topic | Retning | Retained | Indhold (vigtigste felter) | Nærmeste i aftalen |
| --- | --- | --- | --- | --- |
| `locker/01/status` | ESP32 → Pi | Ja | JSON `online: true/false` (også Last Will) | `arduino/forbindelse`, men som ren tekst `online`/`offline` |
| `locker/01/state` | ESP32 → Pi | Ja | `phase`, `door_known`, `door_closed`, `light_on`, `lock_ready`, `session_id` m.m. | `laage/status` `{"lukket": …}` dækker kun lågen |
| `locker/01/climate` | ESP32 → Pi | Ja | `temp_c`, `humidity_pct` | Ingen |
| `locker/01/access/request` | ESP32 → Pi | Nej | `request_id`, `uid` (RFID), `timeout_ms` | `adgang/anmodning`, format mangler (#17) |
| `locker/01/access/decision` | Pi → ESP32 | Nej | `request_id`, `granted`, `session_id`, `action` (`loan`/`return`) | `adgang/svar`, format mangler (#17) |
| `locker/01/event` | ESP32 → Pi | Nej | `event_id`, `sequence`, `type` (fx `unlock_authorized`, `session_confirmed`) | Ingen. Firmwarens egen hændelseslog. |
| `locker/01/event/ack` | Pi → ESP32 | Nej | `event_id`, `stored`, `committed`, `cloud_synced` | Ingen |
| `locker/01/capture/request` | ESP32 → Pi | Nej | `session_id`, `capture_id`, `light_on` | `kamera/anmodning`, men dér er det backend, ikke ESP32, der spørger |
| `locker/01/capture/done` | Pi → ESP32 | Nej | `capture_id`, `ok`, `frame_saved` | Ingen. Kameraet svarer på `kamera/resultat` til backend. |
| `locker/01/session/result` | Pi → ESP32 | Nej | `capture_id`, `outcome`, `candidate_saved` | Delvist `kamera/resultat` |
| `locker/01/recovery/resolve` | Pi → ESP32 | Nej | `session_id`, `recovery_id`, `confirmed` | Ingen |

Den anden vej er der tre topics i aftalen, som firmwaren ikke bruger: `laas/status`, `laas/svar` og `laas/kommando`. Firmwaren styrer låsen ud fra `access/decision` i stedet for en særskilt låsekommando.

## Forslag til næste skridt

Vi foreslår at tage det i to trin: først en lille fælles test med lågesensoren og derefter en aftale om hele udlånsforløbet. Det er et forslag og skal aftales i gruppen.

1. **Første fælles test: lågen.** Firmwaren sender også aftalens format, ved siden af sine egne beskeder. Det kræver ingen ændringer på Pi'en.
    - `udlaansskab/skab1/laage/status` med `{"lukket": true}` eller `{"lukket": false}`, retained, QoS 1, hver gang lågen skifter.
    - `udlaansskab/skab1/arduino/forbindelse` med `online` ved forbindelse og Last Will `offline`, retained.
    - Så kan vi følge en rigtig lågehændelse fra ESP32 over Pi'en til dashboardet i Azure.
2. **Derefter: udlånsforløbet.** Firmwarens forløb med `access`, `event`, `capture`, `session` og `recovery` er mere gennemtænkt end aftalens `adgang/*`, som stadig mangler format. Vi skal beslutte, om vi tager firmwarens beskeder ind i aftalen. Hvis ja, skal de have navne under `udlaansskab/skab1/`, ACL'en skal udvides, og Pi'en skal have en tjeneste, der svarer på dem. Den findes ikke i dag.

Spørgsmål, vi skal blive enige om:

- [ ] Skal topics hedde `udlaansskab/skab1/…` (aftalen) eller `locker/01/…` (firmwaren)?
- [ ] Skal skabets id være `skab1` eller `01`?
- [ ] Hvem på Pi'en svarer på `access/request`, og hvordan får den svaret fra Azure?
- [ ] Skal låsen styres af `access/decision` (firmwaren) eller `laas/kommando` (aftalen)?
- [ ] Hvordan kontrollerer ESP32'en, at en godkendelse kommer fra den autoriserede backend? Topic og ACL alene er ikke nok.

## Grundlag

Oversigten er lavet ud fra koden i repositoriet (firmware senest ændret i commit `5456a3a`), ikke fra en test på hardware. Firmwaren er læst i [`firmware/esp32/SmartLocker_V3/`](../firmware/esp32/SmartLocker_V3/) (`MqttService.cpp`, `LockerApp.cpp`), Pi'ens regler i [`docs/MQTT.md`](MQTT.md), [`infra/raspberry-pi/mosquitto/udlaansskab.acl.in`](../infra/raspberry-pi/mosquitto/udlaansskab.acl.in) og [`services/local-api/local_api/beskeder.py`](../services/local-api/local_api/beskeder.py). Hvis firmwaren er ændret lokalt siden, kan der være forskelle.
