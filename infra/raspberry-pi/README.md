# Autostart på Raspberry Pi (systemd)

Starter skabets tjenester automatisk ved boot og genstarter dem, hvis de går ned.

Skal en ny Pi sættes op fra bunden, så følg [OPSAETNING.md](OPSAETNING.md).

| Fil | Indhold |
| --- | --- |
| `udlaansskab-local-api.service` | Lokal Pi-tjeneste (`services/local-api`), kun på `127.0.0.1:8000` |
| `udlaansskab-kamera.service` | Kameratjenesten (`raspberry_pi/scripts/kamera_service.py`) |
| `udlaansskab.target` | Samler Mosquitto og tjenesterne, så de kan styres samlet |
| `udlaansskab.env.example` | Skabelon til `/etc/udlaansskab/udlaansskab.env` (SKAB, MQTT-login, kameraindstillinger) |
| `install.sh` | Indsætter repo-sti og bruger i filerne og installerer dem |
| `OPSAETNING.md` | Samlet vejledning fra ny Pi til skab, der sender til Azure |

## Installation

Lav først `.venv` i `services/local-api` og `raspberry_pi` som beskrevet i deres README'er, og installér Mosquitto.

```bash
cd infra/raspberry-pi
sudo ./install.sh                # local-api og kamera
sudo ./install.sh --uden-kamera  # kun local-api
```

Scriptet opretter `/etc/udlaansskab/udlaansskab.env` første gang. Filen kan kun læses af root og tjenestebrugeren. Ret `SKAB` og evt. MQTT-login dér, og genstart bagefter. Kør `./install.sh --ud /tmp/units` for at se de færdige filer uden at installere noget.

## Drift

```bash
systemctl status udlaansskab-local-api udlaansskab-kamera
sudo systemctl restart udlaansskab.target
journalctl -u udlaansskab-local-api -f
```

Tjenesterne kører som almindelig bruger, ikke root. De kan kun skrive i deres egne `data`-mapper (og `billeder` for kameraet). Ved fejl genstarter systemd dem efter 5 sekunder, men giver op efter 5 fejl på 2 minutter.

## Test

26-11-2026 på en udviklingsmaskine (Fedora, systemd 262), local-api som bruger-tjeneste mod en lokal Mosquitto:
- Tjenesten startede, og `/health` svarede OK.
- Efter `kill -9` genstartede systemd den, og den forbandt til MQTT igen.
- Ved `systemctl stop` meldte den `backend/forbindelse` = `offline`.

Ikke testet endnu: kameratjenesten under systemd, `install.sh` med sudo, og selve boot på projektets Raspberry Pi 3.

## Mosquitto: login, ACL og TLS

`opsaet-mosquitto.sh` sætter brokeren op efter deny-by-default (#22):

| Listener | Hvem | Beskyttelse |
| --- | --- | --- |
| `127.0.0.1:1883` | local-api og kamera på Pi'en selv | Kun loopback, login kræves |
| `8883` | ESP32 og andre enheder på skabets net | Kun TLS 1.2+, login kræves |

Hver klient har sin egen MQTT-bruger, og ACL-filen (`mosquitto/udlaansskab.acl.in`) giver kun de topics, klienten skal bruge:

| Bruger | Må læse | Må skrive |
| --- | --- | --- |
| `pi-local-api` | `locker/<id>/{status,state,climate,event}` og lokale `kamera/resultat`, `laage/status`, `laas/status`, `arduino/forbindelse`, `pi/forbindelse` | `locker/<id>/event/ack` og lokal `backend/forbindelse` |
| `pi-kamera` | `locker/<id>/{status,state}` og lokale `kamera/anmodning` og `laage/status` | Lokale `kamera/resultat` og `pi/forbindelse` |
| Skabets ESP32-konto | `locker/<id>/{event/ack,access/decision,capture/done,session/result,recovery/resolve}` og lokal `laas/kommando` | `locker/<id>/{status,state,climate,event}` og lokale `laage/status`, `laas/status`, `arduino/forbindelse`, `laas/svar` |

De lokale topics starter med `udlaansskab/<skab>/`. Brokeropsætningen bruger `01` som firmware-ID og skriver det til `esp32-mqtt.env`. Brug `--esp32-id` ved et andet ID i firmwaren. Ingen konto må sende adgangsgodkendelser eller kameraanmodninger.

```bash
sudo ./opsaet-mosquitto.sh --navn <pi-navn> --navn <pi-navn>.local --ip <pi-ip>
sudo ufw allow from 10.0.0.0/24 to any port 8883 proto tcp
```

Brug de navne og IP'er, som ESP32 forbinder til. De kommer i certifikatet, og forbindelsen afvises, hvis navnet ikke passer. Scriptet genbruger eksisterende certifikater og ESP32-passwords. Tilføj `--behold-locker-login` for en installeret ESP32 med den eksisterende bruger `locker-<id>`. Hver installation giver kun én ESP32-konto adgang. [Udrulning uden firmwareændring](../../docs/MQTT-firmware.md) `--forny-certifikater` laver både ny CA og nyt servercertifikat, så alle ESP32-enheder skal have et nyt `ca.crt`. Passwords genereres tilfældigt og vises aldrig i terminalen:

- `/etc/udlaansskab/local-api.env` og `kamera.env` bruges automatisk af systemd-tjenesterne.
- `/etc/udlaansskab/esp32-<skab>.txt` (kun root) gives til den firmwareansvarlige sammen med `/etc/mosquitto/certs/ca.crt`.

### Token til central API

Pi-tjenesten sender kun videre, når `CENTRAL_API_URL` står i `udlaansskab.env`. Tokenet ligger i sin egen fil, så `opsaet-mosquitto.sh` aldrig overskriver det:

```bash
sudo install -m 640 -o root -g "$USER" central-api.env.example /etc/udlaansskab/central-api.env
sudoedit /etc/udlaansskab/central-api.env   # udfyld CENTRAL_API_TOKEN med token fra den webansvarlige
sudo systemctl restart udlaansskab-local-api
```

Nøgler, certifikater og passwords ligger kun i `/etc` og må aldrig committes. `.gitignore` i denne mappe afviser dem. Scriptet advarer, hvis der findes en gammel `listener` i `/etc/mosquitto`, fx den tidligere port 1883 mod LAN. Den skal fjernes.

### Test 26-11-2026

Udviklingsmaskine (Fedora, Mosquitto 2.1.2, OpenSSL 4.0.3) med `--rod`-testopsætning, local-api og Arduino-simulationen. Kun testdata, ingen hardware.

| Test | Resultat |
| --- | --- |
| Anonym klient på loopback | Afvist |
| Forkert password over TLS | Afvist |
| Ukrypteret klient på TLS-porten | Forbindelse tabt, ingen beskeder sluppet igennem |
| Værtsnavn uden for certifikatet | Afvist af klienten |
| TLS 1.1 | Afvist. Normal forbindelse brugte TLS 1.3 |
| local-api via loopback med eget login | Forbundet |
| Simulation som ESP32 over TLS med eget login | Forbundet, tilstande nåede local-api |
| Kommando fra en test-bruger med skriveret til `laas/kommando` | Modtaget og udført af simulationen |
| `pi-local-api` skriver `laas/kommando` | Afvist af ACL |
| `esp32` skriver `kamera/resultat` | Afvist af ACL |
| `pi-kamera` skriver `laas/status` | Afvist af ACL |
| Genkørsel af scriptet | Genbrugte logins og certifikater |
| Passwords i scriptets output | Ingen |

Ikke testet endnu: installation med sudo på Pi, kameratjenesten med login, ESP32 med TLS og firewall-reglen.

## Skabets net lige nu: telefonens hotspot og mDNS

Siden 5. december 2026 er ESP32'en og Pi'en på samme hotspot fra en Android-telefon. ESP32'en finder Pi'en via mDNS som `udlaansskab-pi.local`, fordi hotspottet tildeler skiftende adresser. Pi'ens eget access point i næste afsnit er ikke sat op og står som videre arbejde.

```text
ESP32 --Wi-Fi--> telefonens hotspot <--Wi-Fi-- Pi'en (wlan0, mDNS: udlaansskab-pi.local)
                 telefonens hotspot --mobilnet--> Azure
```

| `Secrets.h` | Værdi |
| --- | --- |
| `WIFI_SSID`, `WIFI_PASSWORD` | Hotspottets navn og password |
| `MQTT_HOST` | `udlaansskab-pi.local` |
| `MQTT_PORT` | `8883` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | Fra `/etc/udlaansskab/esp32-skab1.txt` |
| `MQTT_CA_CERT` | Indholdet af `/etc/mosquitto/certs/ca.crt` |

Servercertifikatet dækker `udlaansskab-pi.local`, `udlaansskab-pi` og `10.0.0.1`, så TLS-kontrollen virker med mDNS-navnet. `avahi-daemon` skal køre på Pi'en:

```bash
systemctl is-active avahi-daemon   # active
ping -c 3 udlaansskab-pi.local     # fra en anden enhed på hotspottet
```

Android skifter hotspottets adresseområde, fx fra `10.141.51.0/24` til `10.35.185.0/24`. Derfor tillader firewallen MQTT og NTP fra hele `wlan0` i stedet for et fast net:

```bash
sudo ufw allow in on wlan0 to any port 8883 proto tcp comment 'MQTT TLS fra skabets Wi-Fi (hotspot)'
sudo ufw allow in on wlan0 to any port 123 proto udp comment 'NTP fra skabets Wi-Fi (hotspot)'
```

Med en fast adresseregel afviste ufw ESP32'en efter et skift. ESP32'en genstartede så igen og igen uden at nå MQTT. `sudo journalctl -k | grep "UFW BLOCK.*DPT=8883"` viser, om ufw blokerer den.

Begrænsninger:

- Alle enheder på hotspottet kan nå MQTT-porten og NTP på Pi'en. MQTT kræver stadig TLS, eget login og topic-ACL. SSH er åben fra alle net.
- ESP32'en har internetadgang gennem hotspottet, hvilket access point-designet undgår.
- Forbindelsen afhænger af telefonen. Tailscale går gennem et relæ og falder ud, når hotspottet forsvinder.
- Skolens net er ikke afprøvet. Zealand-DAT blokerer Tailscale, og Zealand kræver personligt login (802.1X).

Afprøvet 8. december 2026 på projektets Pi 3: ESP32'en forbandt med TLS fra hotspottet efter ændringen af firewallen og meldte `online:true` og `simulated:false`.

## Skabets net: Pi'en som access point

**Status:** Ikke i brug. Det er planlagt som videre arbejde. Skabet bruger i dag telefonens hotspot, se [forrige afsnit](#skabets-net-lige-nu-telefonens-hotspot-og-mdns).

Pi'en laver sit eget Wi-Fi til ESP32'en med den faste adresse `10.0.0.1` og får internet fra en Android-telefon via USB-tethering. ESP32'en bruger derfor altid `MQTT_HOST = "10.0.0.1"`, og certifikatet skal kun laves én gang, uanset telefon og mobilnet.

```text
ESP32 --Wi-Fi--> wlan0 10.0.0.1 (Pi'ens access point)
                 Pi'en usb0 <--USB-tethering-- Android --mobilnet--> Azure
```

ESP32'en får ikke adgang til internettet, kun til Pi'en. Falder mobilnettet ud, kan ESP32 og Pi stadig tale sammen, og Pi-tjenesten gemmer hændelserne, til forbindelsen er tilbage.

Forudsætninger: Raspberry Pi OS Bookworm eller nyere med NetworkManager (`nmcli`). Pi 3 har ét Wi-Fi-kort, så den kan ikke både være access point og på telefonens hotspot. Kortet kan kun 2,4 GHz og WPA2.

### 1. Access point

Sæt landekoden, så Wi-Fi'en må sende, og lav et tilfældigt Wi-Fi-password. Passwordet hører til skabets hemmeligheder: gem det i en adgangskodeadministrator, aldrig i Git eller chat.

```bash
sudo raspi-config nonint do_wifi_country DK
openssl rand -base64 18          # forslag til Wi-Fi-password
read -rs PSK                     # indsæt passwordet; det kommer ikke i shell-historikken
sudo nmcli connection add type wifi ifname wlan0 con-name skabsnet autoconnect yes \
  ssid Udlaansskab-skab1 802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 \
  wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.group ccmp wifi-sec.psk "$PSK" \
  ipv4.method shared ipv4.addresses 10.0.0.1/24 ipv6.method disabled
unset PSK
sudo nmcli connection up skabsnet
```

`ipv4.method shared` giver ESP32'en en adresse i `10.0.0.0/24` via NetworkManagers DHCP. Har Pi'en gemte Wi-Fi-forbindelser fra før, skal de ikke længere starte automatisk, ellers kæmper de om `wlan0`: find dem med `nmcli connection show` og slå dem fra med `sudo nmcli connection modify <navn> connection.autoconnect no`.

### 2. Internet fra telefonen

Forbind telefonen med USB og slå USB-tethering til under Indstillinger → Netværk og internet → Hotspot og tethering. På mange Android-telefoner skal det slås til igen, hver gang kablet sættes i, eller telefonen genstarter. Pi'en ser telefonen som `usb0` (eller `enx…`), og NetworkManager forbinder selv.

```bash
nmcli device status              # wlan0: skabsnet, usb0: forbundet
ping -c 3 1.1.1.1
```

### 3. Firewall

ESP32'en må kun nå DHCP, NTP og MQTT over TLS på Pi'en:

```bash
sudo ufw allow in on wlan0 to any port 67 proto udp                              # DHCP
sudo ufw allow in on wlan0 from 10.0.0.0/24 to 10.0.0.1 port 123 proto udp        # NTP
sudo ufw allow in on wlan0 from 10.0.0.0/24 to 10.0.0.1 port 8883 proto tcp       # MQTT med TLS
sudo ufw status verbose          # "routed" skal være deny eller disabled
```

Hvis SSH er tilladt fra alle net, kan den også nås fra skabsnettet. Det er praktisk, når du sidder ved skabet med en bærbar på skabsnettet, men det giver en enhed på nettet mulighed for at prøve at logge ind. Vurder, om SSH kun skal være tilladt via fx Tailscale.

### 4. Klokkeslæt til ESP32'en

ESP32'en har ingen internetadgang og henter derfor tiden fra Pi'en:

```bash
sudo apt install chrony          # erstatter systemd-timesyncd
printf 'allow 10.0.0.0/24\nlocal stratum 10\n' | sudo tee /etc/chrony/conf.d/skabsnet.conf
sudo systemctl restart chrony
chronyc tracking                 # "Leap status: Normal", når Pi'en har fået tiden fra internettet
```

`local stratum 10` gør, at Pi'en bliver ved med at give sit eget ur videre, når internettet er væk. Uden den holder chrony op med at svare, og en ESP32, der genstarter under et udfald, får ingen tid.

Pi 3 har intet batteridrevet ur (RTC). Starter Pi'en efter strømsvigt uden internet, kan dens ur gå forkert, og så får både ESP32'en og hændelserne i SQLite et forkert tidspunkt, indtil internettet er tilbage. Et RTC-modul på Pi'en, fx DS3231 på I2C, løser det og kan tages med som videre arbejde. Låsen er ikke i fare: kender ESP32'en ikke tiden, skal den afvise kommandoer.

### 5. Certifikat til den faste adresse

ESP32'en stoler på CA-certifikatet (`ca.crt`), ikke på det enkelte servercertifikat. Behold derfor CA'en, og lav kun et nyt servercertifikat med den faste adresse:

```bash
sudo rm -f /etc/mosquitto/certs/server.crt   # kun hvis Pi'en allerede har et certifikat uden 10.0.0.1
sudo ./opsaet-mosquitto.sh --navn <pi-navn> --ip 10.0.0.1
```

Scriptet genbruger CA og passwords og laver et nyt servercertifikat, fordi `server.crt` mangler. ESP32'ens `ca.crt` og login virker stadig. Brug ikke `--forny-certifikater` her: det laver også en ny CA, og så skal ESP32'en have et nyt `ca.crt`.

### 6. Værdier til ESP32'ens `Secrets.h`

| `Secrets.h` | Værdi |
| --- | --- |
| `WIFI_SSID` | `Udlaansskab-skab1` |
| `WIFI_PASSWORD` | Wi-Fi-passwordet fra trin 1 |
| `MQTT_HOST` | `10.0.0.1` |
| `MQTT_PORT` | `8883` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | Fra `/etc/udlaansskab/esp32-skab1.txt` |
| `MQTT_CA_CERT` | Indholdet af `/etc/mosquitto/certs/ca.crt` |
| `NTP_SERVER1`, `NTP_SERVER2` | `10.0.0.1` |

### 7. Kontrol

Med en bærbar på `Udlaansskab-skab1` og en kopi af `ca.crt`:

```bash
openssl s_client -connect 10.0.0.1:8883 -CAfile ca.crt -verify_ip 10.0.0.1 </dev/null | grep "Verify return code"   # 0 (ok)
curl -m 5 https://1.1.1.1        # skal fejle: skabsnettet har ikke adgang til internettet
```

Genstart Pi'en, og tjek, at `skabsnet` kommer op af sig selv, og at Pi-tjenesten sender hændelser videre, når tetheringen er slået til.

Ikke afprøvet: opsætningen er skrevet ud fra NetworkManagers, ufw's og chronys dokumentation og er ikke kørt på projektets Raspberry Pi 3. Især skal det kontrolleres, at NetworkManagers deling (`ipv4.method shared`) ikke åbner for videresendelse til internettet forbi ufw. Det viser `curl`-testen.
