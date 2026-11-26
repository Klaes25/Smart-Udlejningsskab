#!/usr/bin/env bash
# Installerer skabets Pi-tjenester som systemd-tjenester, så de starter ved boot.
#
#   sudo ./install.sh                 # local-api + kamera
#   sudo ./install.sh --uden-kamera   # kun local-api (fx uden model/kamera)
#   ./install.sh --ud /tmp/units      # skriv kun de færdige filer til en mappe (test, ingen root)
#
# Forudsætninger: Mosquitto er installeret, og .venv er lavet i services/local-api
# (og raspberry_pi, hvis kameraet bruges) som beskrevet i deres README'er.
set -euo pipefail

MAPPE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$MAPPE/../.." && pwd)"
BRUGER="${SUDO_USER:-$(id -un)}"
KAMERA=1
UD=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --uden-kamera) KAMERA=0 ;;
    --bruger) BRUGER="$2"; shift ;;
    --ud) UD="$2"; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Ukendt valg: $1" >&2; exit 2 ;;
  esac
  shift
done

# Stierne indsættes i unit-filerne; mellemrum eller specialtegn ville ødelægge dem.
if [[ ! "$REPO" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  echo "Repo-stien må kun indeholde A-Z a-z 0-9 . _ - /: $REPO" >&2; exit 1
fi
if [[ ! "$BRUGER" =~ ^[a-z_][a-z0-9_-]*$ ]] || [[ "$BRUGER" == root ]]; then
  echo "Ugyldig eller forbudt tjenestebruger: $BRUGER (tjenesterne må ikke køre som root)" >&2; exit 1
fi

TJENESTER=(udlaansskab-local-api.service)
[[ $KAMERA == 1 ]] && TJENESTER+=(udlaansskab-kamera.service)

lav_fil() {  # $1 = kildefil, $2 = destination
  sed -e "s|@REPO@|$REPO|g" -e "s|@BRUGER@|$BRUGER|g" "$MAPPE/$1" > "$2"
}

lav_target() {  # target uden kameraet, hvis det er fravalgt
  if [[ $KAMERA == 1 ]]; then
    cp "$MAPPE/udlaansskab.target" "$1"
  else
    sed 's| udlaansskab-kamera.service||' "$MAPPE/udlaansskab.target" > "$1"
  fi
}

if [[ -n "$UD" ]]; then
  mkdir -p "$UD"
  for t in "${TJENESTER[@]}"; do lav_fil "$t" "$UD/$t"; done
  lav_target "$UD/udlaansskab.target"
  echo "Filer skrevet til $UD (intet installeret)."
  exit 0
fi

[[ $EUID -eq 0 ]] || { echo "Kør med sudo (eller brug --ud til test)." >&2; exit 1; }

# Tjek at alt findes, før noget installeres.
mangler=0
[[ -x "$REPO/services/local-api/.venv/bin/uvicorn" ]] || { echo "Mangler services/local-api/.venv (se services/local-api/README.md)" >&2; mangler=1; }
if [[ $KAMERA == 1 ]]; then
  [[ -x "$REPO/raspberry_pi/.venv/bin/python" ]] || { echo "Mangler raspberry_pi/.venv (se raspberry_pi/README.md)" >&2; mangler=1; }
  [[ -f "$REPO/raspberry_pi/models/udlaan_model.tflite" ]] || { echo "Mangler raspberry_pi/models/udlaan_model.tflite" >&2; mangler=1; }
fi
systemctl list-unit-files mosquitto.service >/dev/null 2>&1 || { echo "Mosquitto er ikke installeret (sudo apt install mosquitto)" >&2; mangler=1; }
[[ $mangler == 0 ]] || { echo "Brug --uden-kamera for kun at installere local-api." >&2; exit 1; }

# Mapper tjenesterne må skrive i (skal findes, ellers kan systemd ikke starte dem).
install -d -o "$BRUGER" -g "$BRUGER" "$REPO/services/local-api/data"
if [[ $KAMERA == 1 ]]; then
  install -d -o "$BRUGER" -g "$BRUGER" "$REPO/raspberry_pi/data" "$REPO/raspberry_pi/billeder"
fi

# Indstillinger og hemmeligheder: kun root og tjenestebrugeren kan læse dem.
install -d -m 750 -o root -g "$BRUGER" /etc/udlaansskab
if [[ ! -f /etc/udlaansskab/udlaansskab.env ]]; then
  install -m 640 -o root -g "$BRUGER" "$MAPPE/udlaansskab.env.example" /etc/udlaansskab/udlaansskab.env
  echo "Oprettede /etc/udlaansskab/udlaansskab.env – ret SKAB og evt. MQTT-login."
fi

for t in "${TJENESTER[@]}"; do lav_fil "$t" "/etc/systemd/system/$t"; done
lav_target /etc/systemd/system/udlaansskab.target
if [[ $KAMERA == 0 && -f /etc/systemd/system/udlaansskab-kamera.service ]]; then
  systemctl disable --now udlaansskab-kamera.service || true
  rm -f /etc/systemd/system/udlaansskab-kamera.service
fi

systemctl daemon-reload
systemctl enable mosquitto.service "${TJENESTER[@]}" udlaansskab.target
systemctl restart udlaansskab.target "${TJENESTER[@]}"

sleep 3
systemctl --no-pager --lines=0 status mosquitto.service "${TJENESTER[@]}" || true
echo
echo "Færdig. Logs: journalctl -u udlaansskab-local-api -f"
