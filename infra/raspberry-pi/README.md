# Autostart på Raspberry Pi (systemd)

Starter skabets tjenester automatisk ved boot og genstarter dem, hvis de går ned.

| Fil | Indhold |
| --- | --- |
| `udlaansskab-local-api.service` | Lokal Pi-tjeneste (`services/local-api`), kun på `127.0.0.1:8000` |
| `udlaansskab-kamera.service` | Kameratjenesten (`raspberry_pi/scripts/kamera_service.py`) |
| `udlaansskab.target` | Samler Mosquitto og tjenesterne, så de kan styres samlet |
| `udlaansskab.env.example` | Skabelon til `/etc/udlaansskab/udlaansskab.env` (SKAB, MQTT-login, kameraindstillinger) |
| `install.sh` | Indsætter repo-sti og bruger i filerne og installerer dem |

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
| `pi-local-api` | `kamera/resultat`, `laage/status`, `laas/status`, `arduino/forbindelse`, `pi/forbindelse` | `backend/forbindelse` |
| `pi-kamera` | `kamera/anmodning`, `laage/status` | `kamera/resultat`, `pi/forbindelse` |
| `esp32-<skab>` | `laas/kommando` | `laage/status`, `laas/status`, `laas/svar`, `arduino/forbindelse` |

Ingen må endnu skrive `laas/kommando` eller `kamera/anmodning`. Det gives først til den autoriserede backend, når kommandovejen er designet.

```bash
sudo ./opsaet-mosquitto.sh --navn <pi-navn> --navn <pi-navn>.local --ip <pi-ip>
sudo ufw allow from 10.0.0.0/24 to any port 8883 proto tcp
```

Brug de navne og IP'er, som ESP32 forbinder til. De kommer i certifikatet, og forbindelsen afvises, hvis navnet ikke passer. Scriptet genbruger eksisterende certifikater og passwords. `--forny-certifikater` laver nye. Passwords genereres tilfældigt og vises aldrig i terminalen:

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
