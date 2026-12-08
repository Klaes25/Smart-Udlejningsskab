# Opsætning af skabets Raspberry Pi fra bunden

Vejledningen fører en ny Raspberry Pi frem til, at den modtager beskeder fra ESP32'en over sit eget Wi-Fi og sender hændelser til webappen i Azure. Følg trinene i rækkefølge. Detaljerne står i de README'er, der henvises til.

**Status:** Ikke afprøvet samlet. Delene er afprøvet hver for sig på en udviklingsmaskine og en test-Pi, men ingen har endnu fulgt vejledningen på projektets Raspberry Pi 3. Notér dato, resultat og afvigelser nederst, når det er gjort.

```text
ESP32 --Wi-Fi "Udlaansskab-skab1"--> Pi 10.0.0.1: Mosquitto (TLS 8883) -> Pi-tjeneste -> SQLite
                                     Pi usb0 <--USB-tethering-- Android --mobilnet--> webappen i Azure
```

## Det skal du bruge

- Raspberry Pi 3 eller nyere, SD-kort, strømforsyning og evt. kamera.
- En Android-telefon med mobildata og et USB-kabel, der kan overføre data.
- En GitHub-konto med adgang til repositoriet (det er privat).
- Et token til skabet fra den webansvarlige (trin 6).
- Hvis Mosquitto allerede er sat op på en test-Pi, som ESP32'en er konfigureret til: adgang til den (trin 5).

## 1. Styresystem

Installér **Raspberry Pi OS Lite (64-bit)**, Bookworm eller nyere, med Raspberry Pi Imager. 64-bit er et krav for billedgenkendelsen, og NetworkManager er et krav for skabsnettet. Slå SSH til i Imager, og brug en SSH-nøgle i stedet for password.

Kontrollér efter første boot:

```bash
uname -m                         # aarch64
nmcli --version                  # NetworkManager findes
sudo raspi-config nonint do_wifi_country DK
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y git mosquitto mosquitto-clients openssl ufw chrony python3-venv
```

Pi'en har brug for internet under installationen. Brug USB-tetheringen fra trin 3, eller et netværkskabel.

## 2. Repositoriet og Python-miljøerne

Repositoriet er privat. Brug helst en deploy key med kun læseadgang (GitHub → repositoriet → Settings → Deploy keys), så Pi'en ikke har adgang til din egen GitHub-konto.

```bash
cd ~
git clone git@github.com:Klaes25/Smart-Udlejningsskab.git
cd Smart-Udlejningsskab/services/local-api
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Bruges kameraet, laves også kameraets miljø som beskrevet i [raspberry_pi/README.md](../../raspberry_pi/README.md#kørsel-på-raspberry-pi-3), og modellen kopieres til `raspberry_pi/models/`.

Stien til repositoriet skrives ind i systemd-tjenesterne i trin 7. Flyt det ikke bagefter.

## 3. Skabsnet og internet

**Nuværende opsætning:** ESP32 og Pi er på samme telefonhotspot, og ESP32'en finder Pi'en som `udlaansskab-pi.local`. Følg [Skabets net lige nu](README.md#skabets-net-lige-nu-telefonens-hotspot-og-mdns) i stedet for access point-trinene nedenfor. Access point-designet står som videre arbejde.

Følg [Skabets net: Pi'en som access point](README.md#skabets-net-pien-som-access-point), trin 1–4: access point med `10.0.0.1`, USB-tethering fra Android, firewall og NTP. NTP-trinnet sørger også for, at Pi'en giver tiden videre, når internettet er væk.

Slå SSH til i firewallen, **før** ufw aktiveres, ellers lukker du dig selv ude:

```bash
sudo ufw allow OpenSSH
sudo ufw enable
```

Vil du kunne logge ind på Pi'en hjemmefra, så installér Tailscale efter vejledningen på tailscale.com. Bemærk, at skolens net Zealand-DAT blokerer Tailscale.

## 4. Gamle Mosquitto-indstillinger

En tidligere `listener` uden login omgår hele opsætningen. Kontrollér:

```bash
ls /etc/mosquitto/conf.d/
grep -rE '^\s*(listener|port|allow_anonymous)' /etc/mosquitto/mosquitto.conf /etc/mosquitto/conf.d/
```

Flyt alle filer, der ikke hedder `udlaansskab.conf`, ud af `conf.d`, fx `sudo mv /etc/mosquitto/conf.d/lokal.conf ~/`.

## 5. Mosquitto med login, ACL og TLS

Vælg **a** eller **b**.

**a. Første gang.** Der findes ingen CA og intet ESP32-login endnu:

```bash
cd ~/Smart-Udlejningsskab/infra/raspberry-pi
sudo ./opsaet-mosquitto.sh --navn "$(hostname)" --ip 10.0.0.1
```

**b. Overtag fra en test-Pi.** ESP32'en er allerede sat op mod en test-Pi. Flyt CA, servercertifikat og ESP32-login, så ESP32'en kun skal have ændret `MQTT_HOST`. Servercertifikatet skal være lavet med `--ip 10.0.0.1` på test-Pi'en.

På test-Pi'en:

```bash
sudo tar -C / -czpf ~/mqtt-noegler.tgz \
  etc/udlaansskab/ca/ca.key etc/mosquitto/certs/ca.crt etc/mosquitto/certs/server.crt \
  etc/mosquitto/certs/server.key etc/mosquitto/udlaansskab.passwd etc/udlaansskab/esp32-skab1.txt
sudo chown "$USER" ~/mqtt-noegler.tgz && chmod 600 ~/mqtt-noegler.tgz
scp ~/mqtt-noegler.tgz <bruger>@<skabets-pi>:~
rm ~/mqtt-noegler.tgz
```

På skabets Pi:

```bash
sudo tar -C / -xzpf ~/mqtt-noegler.tgz && rm ~/mqtt-noegler.tgz
cd ~/Smart-Udlejningsskab/infra/raspberry-pi
sudo ./opsaet-mosquitto.sh --navn "$(hostname)" --ip 10.0.0.1
```

Scriptet skal skrive "Genbruger login for esp32-skab1". Kør det **ikke** med `--forny-certifikater`, for så laves en ny CA, og ESP32'en afviser Pi'en. Slet bagefter CA-nøglen på test-Pi'en, så kun skabets Pi kan udstede certifikater, som ESP32'en stoler på: `sudo rm /etc/udlaansskab/ca/ca.key`.

Arkivet indeholder CA-nøglen og ESP32'ens password. Flyt det kun med `scp` (fx over Tailscale), aldrig via chat, mail, USB-nøgle, der deles, eller Git.

Detaljer om brugere og ACL: [Mosquitto: login, ACL og TLS](README.md#mosquitto-login-acl-og-tls).

## 6. Forbindelse til Azure

Lav den fælles indstillingsfil ud fra skabelonen, og sæt skabets navn og adressen på webappen. `install.sh` i trin 7 overskriver den ikke, når den findes.

```bash
cd ~/Smart-Udlejningsskab/infra/raspberry-pi
sudo install -m 640 -o root -g "$USER" udlaansskab.env.example /etc/udlaansskab/udlaansskab.env
sudoedit /etc/udlaansskab/udlaansskab.env
#   SKAB=skab1
#   CENTRAL_API_URL=https://skab-dash.swedencentral.cloudapp.azure.com:8443/api/pi/haendelser
```

Tokenet lægges i sin egen fil. Den webansvarlige udsteder det med `ops cabinet-token` og giver det til dig direkte:

```bash
sudo install -m 640 -o root -g "$USER" central-api.env.example /etc/udlaansskab/central-api.env
sudoedit /etc/udlaansskab/central-api.env    # udfyld CENTRAL_API_TOKEN
```

Findes `central-api.env.example` ikke i din udgave af repositoriet, så lav filen med `/dev/null` i stedet og skriv `CENTRAL_API_TOKEN=<token>`. Se [Token til central API](README.md#token-til-central-api).

## 7. Autostart

```bash
cd ~/Smart-Udlejningsskab/infra/raspberry-pi
sudo ./install.sh                # eller --uden-kamera
sudo systemctl restart udlaansskab.target
```

Se [Installation](README.md#installation) og [Drift](README.md#drift).

## 8. Kontrol

På Pi'en:

```bash
systemctl status mosquitto udlaansskab-local-api
curl -s 127.0.0.1:8000/health    # status ok, mqtt forbundet
# Tokenet må ikke stå i loggen. Forventet resultat: 0
sudo journalctl -u udlaansskab-local-api | grep -cFf <(sudo sed -n 's/^CENTRAL_API_TOKEN=//p' /etc/udlaansskab/central-api.env)
```

På en isoleret testbroker bruges en bærbar på skabsnettet med en kopi af `ca.crt` og test-ESP32-login.

```bash
openssl s_client -connect 10.0.0.1:8883 -CAfile ca.crt -verify_ip 10.0.0.1 </dev/null | grep "Verify return code"   # 0 (ok)
curl -m 5 https://1.1.1.1        # skal fejle: skabsnettet har ikke adgang til internettet
read -rs PW                      # ESP32-passwordet, kommer ikke i historikken
mosquitto_pub -h 10.0.0.1 -p 8883 --cafile ca.crt -u esp32-skab1 -P "$PW" \
  -t locker/01/status -q 1 -r -m '{"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","online":true,"simulated":true}'
mosquitto_pub -h 10.0.0.1 -p 8883 --cafile ca.crt -u esp32-skab1 -P "$PW" \
  -t locker/01/state -q 1 -r -m '{"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","door_known":true,"door_closed":true,"simulated":true}'
```

Kør `curl -s 127.0.0.1:8000/health` på Pi'en igen. `sendt` i `udbakke` stiger for de nye observationer. Dashboardet viser en lukket låge, mens målingen er aktuel.

Genstart til sidst Pi'en, slå USB-tetheringen til, og kontrollér, at alt ovenfor stadig virker uden at du gør andet.

## 9. Til den firmwareansvarlige

Med telefonens hotspot bruges værdierne i [Skabets net lige nu](README.md#skabets-net-lige-nu-telefonens-hotspot-og-mdns). Med access point: udlevér værdierne fra [trin 6 i skabsnet-afsnittet](README.md#6-værdier-til-esp32ens-secretsh): Wi-Fi-navn og -password, `MQTT_HOST = "10.0.0.1"`, port 8883, `ca.crt` og indholdet af `/etc/udlaansskab/esp32-skab1.txt`. Passwords gives direkte, aldrig i chat eller Git. `ca.crt` er offentligt.

Firmwaren og Pi'en skal også bruge de samme topics. Se [docs/MQTT.md](../../docs/MQTT.md).

## Afprøvning

| Dato | Pi og OS | Hvem | Resultat og afvigelser |
| --- | --- | --- | --- |
| | | | |
