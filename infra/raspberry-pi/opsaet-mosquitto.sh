#!/usr/bin/env bash
# Sætter Mosquitto op med login, ACL og TLS til skabet (#22).
#
#   sudo ./opsaet-mosquitto.sh --navn <pi-navn> --ip <pi-ip>
#   sudo ./opsaet-mosquitto.sh --navn <pi-navn> --ip <pi-ip> --forny-certifikater
#   Tilføj --behold-locker-login, hvis ESP32 bruger en eksisterende locker-<id>-konto.
#   ./opsaet-mosquitto.sh --rod /tmp/test --navn localhost --port-lokal 18831 --port-tls 18883   # test uden root
#
# Laver (eller genbruger):
#   /etc/udlaansskab/ca/ca.key                 CA-nøgle, kun root (0600)
#   /etc/mosquitto/certs/{ca,server}.crt        certifikater (offentlige)
#   /etc/mosquitto/certs/server.key             servernøgle, root:mosquitto (0640)
#   /etc/mosquitto/udlaansskab.{passwd,acl}     brugere og topic-rettigheder
#   /etc/mosquitto/conf.d/udlaansskab.conf      listeners
#   /etc/udlaansskab/{local-api,kamera}.env     MQTT-login til tjenesterne (0640 root:<bruger>)
#   /etc/udlaansskab/esp32-mqtt.env            ESP32_LOCKER_ID til begge tjenester
#   /etc/udlaansskab/esp32-<skab>.txt           MQTT-login til ESP32 (0600, kun root)
# Passwords genereres tilfældigt og skrives aldrig til terminalen eller loggen.
set -euo pipefail

MAPPE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKAB=skab1
ESP32_ID=01
BEHOLD_LOCKER_LOGIN=0
BRUGER="${SUDO_USER:-$(id -un)}"
ROD=""
PORT_LOKAL=1883
PORT_TLS=8883
FORNY=0
NAVNE=()
IPER=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skab) SKAB="$2"; shift ;;
    --esp32-id) ESP32_ID="$2"; shift ;;
    --behold-locker-login) BEHOLD_LOCKER_LOGIN=1 ;;
    --navn) NAVNE+=("$2"); shift ;;
    --ip) IPER+=("$2"); shift ;;
    --bruger) BRUGER="$2"; shift ;;
    --rod) ROD="$2"; shift ;;
    --port-lokal) PORT_LOKAL="$2"; shift ;;
    --port-tls) PORT_TLS="$2"; shift ;;
    --forny-certifikater) FORNY=1 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "Ukendt valg: $1" >&2; exit 2 ;;
  esac
  shift
done

fejl() { echo "Fejl: $*" >&2; exit 1; }

# ---------- validering af input (indsættes i konfigurationsfiler) ----------
[[ "$SKAB" =~ ^[a-z0-9_]{1,32}$ ]] || fejl "--skab må kun indeholde a-z, 0-9 og _ (1-32 tegn)"
[[ "$ESP32_ID" =~ ^[a-z0-9_]{1,32}$ ]] || fejl "--esp32-id må kun indeholde a-z, 0-9 og _ (1-32 tegn)"
[[ "$BRUGER" =~ ^[a-z_][a-z0-9_-]*$ && "$BRUGER" != root ]] || fejl "ugyldig eller forbudt tjenestebruger: $BRUGER"
[[ "$PORT_LOKAL" =~ ^[0-9]{1,5}$ && "$PORT_TLS" =~ ^[0-9]{1,5}$ ]] || fejl "porte skal være tal"
[[ ${#NAVNE[@]} -gt 0 || ${#IPER[@]} -gt 0 ]] || fejl "angiv mindst én --navn eller --ip, som ESP32 forbinder til"
for n in "${NAVNE[@]}"; do [[ "$n" =~ ^[A-Za-z0-9.-]{1,253}$ ]] || fejl "ugyldigt navn: $n"; done
for i in "${IPER[@]}"; do [[ "$i" =~ ^[0-9.]{7,15}$|^[0-9a-fA-F:]{2,39}$ ]] || fejl "ugyldig IP: $i"; done
if [[ -n "$ROD" ]]; then
  [[ "$ROD" =~ ^/[A-Za-z0-9._/-]+$ ]] || fejl "--rod skal være en absolut sti uden specialtegn"
else
  [[ $EUID -eq 0 ]] || fejl "kør med sudo (eller brug --rod til test)"
  command -v mosquitto >/dev/null || fejl "Mosquitto er ikke installeret (sudo apt install mosquitto)"
fi
command -v openssl >/dev/null || fejl "openssl mangler"
command -v mosquitto_passwd >/dev/null || fejl "mosquitto_passwd mangler"

ETC="$ROD/etc"
CERTS="$ETC/mosquitto/certs"
CA_MAPPE="$ETC/udlaansskab/ca"
UDL="$ETC/udlaansskab"
ESP_BRUGER="esp32-$SKAB"
if [[ $BEHOLD_LOCKER_LOGIN == 1 ]]; then
  ESP_BRUGER="locker-$ESP32_ID"
  [[ -f "$ETC/mosquitto/udlaansskab.passwd" ]] &&
    grep -q "^$ESP_BRUGER:" "$ETC/mosquitto/udlaansskab.passwd" ||
    fejl "--behold-locker-login kræver konto $ESP_BRUGER i brokerens eksisterende passwordfil"
fi
umask 077
mkdir -p "$CERTS" "$CA_MAPPE" "$ETC/mosquitto/conf.d" "$UDL"

# Ejer/rettigheder sættes kun ved rigtig installation; i --rod-test ejer brugeren alt.
ejer() {  # ejer <bruger:gruppe> <mode> <fil...>
  local eg="$1" mode="$2"; shift 2
  chmod "$mode" "$@"
  [[ -z "$ROD" ]] && chown "$eg" "$@"
  return 0
}

# ---------- certifikater ----------
if [[ $FORNY == 1 || ! -f "$CA_MAPPE/ca.key" ]]; then
  echo "Laver CA (gyldig 5 år) …"
  openssl ecparam -name prime256v1 -genkey -noout -out "$CA_MAPPE/ca.key"
  openssl req -x509 -new -key "$CA_MAPPE/ca.key" -sha256 -days 1825 \
    -subj "/CN=Udlaansskab $SKAB CA" -out "$CERTS/ca.crt"
  FORNY=1  # ny CA kræver nyt servercertifikat
fi
if [[ $FORNY == 1 || ! -f "$CERTS/server.crt" ]]; then
  echo "Laver servercertifikat (gyldigt 825 dage) …"
  san=""
  for n in "${NAVNE[@]}"; do san+="DNS:$n,"; done
  for i in "${IPER[@]}"; do san+="IP:$i,"; done
  ext="$(mktemp)"; trap 'rm -f "$ext"' EXIT
  printf 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "${san%,}" > "$ext"
  openssl ecparam -name prime256v1 -genkey -noout -out "$CERTS/server.key"
  openssl req -new -key "$CERTS/server.key" -subj "/CN=${NAVNE[0]:-${IPER[0]}}" -out "$CERTS/server.csr"
  openssl x509 -req -in "$CERTS/server.csr" -CA "$CERTS/ca.crt" -CAkey "$CA_MAPPE/ca.key" \
    -CAcreateserial -days 825 -sha256 -extfile "$ext" -out "$CERTS/server.crt" 2>/dev/null
  rm -f "$CERTS/server.csr" "$CERTS/ca.srl"
fi
ejer root:root 600 "$CA_MAPPE/ca.key"
ejer root:root 644 "$CERTS/ca.crt" "$CERTS/server.crt"
ejer root:mosquitto 640 "$CERTS/server.key"

# ---------- brugere og passwords ----------
PASSWD="$ETC/mosquitto/udlaansskab.passwd"
[[ -f "$PASSWD" ]] || : > "$PASSWD"
chmod 600 "$PASSWD"

nyt_password() { openssl rand -base64 33 | tr -d '/+=\n' | cut -c1-32; }

saet_password() {  # saet_password <mqtt-bruger> -> skriver passwordet på stdout
  local pw; pw="$(nyt_password)"
  # Via stdin, så passwordet ikke ses i procesoversigten.
  printf '%s\n%s\n' "$pw" "$pw" | mosquitto_passwd "$PASSWD" "$1" >/dev/null 2>&1 || fejl "kunne ikke sætte password for $1"
  printf '%s' "$pw"
}

tjeneste_login() {  # tjeneste_login <mqtt-bruger> <env-fil>
  local fil="$UDL/$2"
  if [[ -f "$fil" ]] && grep -q "^$1:" "$PASSWD"; then
    echo "Genbruger login for $1"
  else
    local pw; pw="$(saet_password "$1")"
    printf 'MQTT_HOST=localhost\nMQTT_PORT=%s\nMQTT_USERNAME=%s\nMQTT_PASSWORD=%s\n' "$PORT_LOKAL" "$1" "$pw" > "$fil"
    echo "Lavede login for $1 i $fil"
  fi
  ejer "root:$BRUGER" 640 "$fil"
}

tjeneste_login pi-local-api local-api.env
tjeneste_login pi-kamera kamera.env

ESP_FIL="$UDL/$ESP_BRUGER.txt"
if grep -q "^$ESP_BRUGER:" "$PASSWD"; then
  echo "Genbruger login for $ESP_BRUGER"
else
  pw="$(saet_password "$ESP_BRUGER")"
  {
    echo "# MQTT-login til ESP32 i $SKAB. Del kun med den firmwareansvarlige, aldrig i Git."
    echo "broker_port=$PORT_TLS (kun TLS)"
    echo "broker_navne=${NAVNE[*]} ${IPER[*]}"
    echo "brugernavn=$ESP_BRUGER"
    echo "password=$pw"
    echo "ca_certifikat=$CERTS/ca.crt (offentligt, skal ind i firmwaren)"
  } > "$ESP_FIL"
  echo "Lavede login for $ESP_BRUGER i $ESP_FIL"
fi
if [[ -f "$ESP_FIL" ]]; then ejer root:root 600 "$ESP_FIL"; fi
ejer root:mosquitto 640 "$PASSWD"

# ---------- konfiguration og ACL ----------
printf 'ESP32_LOCKER_ID=%s\n' "$ESP32_ID" > "$UDL/esp32-mqtt.env"
ejer "root:$BRUGER" 640 "$UDL/esp32-mqtt.env"
sed -e "s|@SKAB@|$SKAB|g" -e "s|@ESP32_ID@|$ESP32_ID|g" -e "s|@ESP32_USER@|$ESP_BRUGER|g" \
  "$MAPPE/mosquitto/udlaansskab.acl.in" > "$ETC/mosquitto/udlaansskab.acl"
sed -e "s|@ETC@|$ETC|g" -e "s|@PORT_LOKAL@|$PORT_LOKAL|g" -e "s|@PORT_TLS@|$PORT_TLS|g" \
  "$MAPPE/mosquitto/udlaansskab.conf.in" > "$ETC/mosquitto/conf.d/udlaansskab.conf"
ejer root:mosquitto 640 "$ETC/mosquitto/udlaansskab.acl"
ejer root:root 644 "$ETC/mosquitto/conf.d/udlaansskab.conf"

if [[ -n "$ROD" ]]; then
  echo "Testopsætning skrevet under $ROD. Start: mosquitto -c $ETC/mosquitto/conf.d/udlaansskab.conf"
  exit 0
fi

# Andre listeners (fx en gammel 'listener 1883' åben mod LAN) ville omgå opsætningen.
andre=$(grep -lE '^\s*(listener|port)\s' /etc/mosquitto/mosquitto.conf /etc/mosquitto/conf.d/*.conf 2>/dev/null | grep -v udlaansskab.conf || true)
if [[ -n "$andre" ]]; then
  echo "ADVARSEL: andre listeners findes i: $andre" >&2
  echo "Fjern dem, ellers er brokeren stadig åben uden TLS/login på dem." >&2
fi

systemctl restart mosquitto.service
sleep 1
systemctl --no-pager --lines=5 status mosquitto.service || fejl "Mosquitto startede ikke – se journalctl -u mosquitto"
for t in udlaansskab-local-api udlaansskab-kamera; do
  systemctl is-enabled --quiet "$t" 2>/dev/null && systemctl restart "$t"
done
echo
echo "Færdig. Åbn kun port $PORT_TLS i firewallen for skabets net, fx:"
echo "  sudo ufw allow from 10.0.0.0/24 to any port $PORT_TLS proto tcp"
if [[ -f "$ESP_FIL" ]]; then echo "ESP32-login ligger i $ESP_FIL (kun root kan læse den)."; fi
