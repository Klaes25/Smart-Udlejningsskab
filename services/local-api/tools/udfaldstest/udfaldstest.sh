#!/usr/bin/env bash
# Internetudfald og ende-til-ende på test-Pi: Pi-tjenesten -> (proxy) -> HTTPS -> Azure.
# Udfald simuleres ved at stoppe en lokal CONNECT-proxy, som Pi-tjenesten sender igennem.
# Brug: ./udfaldstest.sh <DNS-navn[:port]> < tokenfil
# Tokenet læses fra stdin og skrives aldrig til disk eller log. Kræver .venv i services/local-api.
set -euo pipefail
IFS= read -r TOKEN
[[ ${#TOKEN} -ge 20 ]] || { echo "Mangler token på stdin"; exit 1; }

DNS="${1:?Brug: $0 <DNS-navn[:port]> < tokenfil}"
URL="https://$DNS/api/pi/haendelser"
DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$DIR/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'oprydning; rm -rf "$WORK"' EXIT
MQ=18830; API=18000; PROXY=18888
PY="$REPO/.venv/bin/python"

oprydning() { kill "${API_PID:-}" "${MQ_PID:-}" "${PX_PID:-}" 2>/dev/null || true; }
ts() { date -u +%H:%M:%S; }
health() { curl -s "127.0.0.1:$API/health" | "$PY" "$DIR/health.py"; }
sendt() { curl -s "127.0.0.1:$API/health" | "$PY" "$DIR/health.py" sendt; }
start_proxy() { "$PY" "$DIR/proxy.py" $PROXY "$DNS" >>"$WORK/proxy.log" 2>&1 & PX_PID=$!; sleep 1; }
start_api() {
  ( cd "$REPO"
    HTTPS_PROXY="http://127.0.0.1:$PROXY" NO_PROXY=127.0.0.1,localhost \
    CENTRAL_API_TOKEN="$TOKEN" CENTRAL_API_URL="$URL" SKAB=skab1 \
    MQTT_HOST=127.0.0.1 MQTT_PORT=$MQ LOCAL_API_DB="$WORK/local_api.db" VIDERESEND_INTERVAL=3 \
    exec .venv/bin/uvicorn local_api.app:app --host 127.0.0.1 --port $API ) >>"$WORK/api.log" 2>&1 & API_PID=$!
  sleep 5
}
pub() {
  mosquitto_pub -p "$MQ" -t locker/01/state -q 1 \
    -m "{\"schema\":3,\"locker_id\":\"01\",\"boot_id\":\"0123456789abcdef0123456789abcdef\",\"door_known\":true,\"door_closed\":$1,\"simulated\":true}"
  sleep 1
}
vent_paa_sendt() {  # $1 = forventet antal sendte, $2 = maks sekunder
  local start=$SECONDS
  while (( SECONDS - start < $2 )); do [[ "$(sendt)" == "$1" ]] && { echo "$(ts) $1 sendt efter $((SECONDS-start)) s"; return 0; }; sleep 2; done
  echo "$(ts) FEJL: ikke $1 sendt efter $2 s"; return 1
}

echo "Test-Pi: $(hostname), $(uname -m), $(. /etc/os-release; echo "$PRETTY_NAME"), Python $("$PY" -V | cut -d' ' -f2)"
echo "Start: $(date -u '+%Y-%m-%d %H:%M:%S') UTC. Mål: $URL"

/usr/sbin/mosquitto -p $MQ >"$WORK/mq.log" 2>&1 & MQ_PID=$!
sleep 1; start_proxy; start_api

echo; echo "== T1 Normal drift: 2 hændelser"
pub false; pub true
vent_paa_sendt 2 30; health

echo; echo "== T2 Udfald: proxy stoppet, 3 hændelser"
kill $PX_PID; wait $PX_PID 2>/dev/null || true
pub false; pub true; pub false
sleep 15; health

echo; echo "== T3 Pi-tjenesten genstartes under udfaldet"
kill $API_PID; wait $API_PID 2>/dev/null || true
start_api; health

echo; echo "== T4 Forbindelsen genoprettes"
start_proxy
vent_paa_sendt 5 300; health

echo; echo "== T5 Gensendelse af en allerede leveret hændelse"
HTTPS_PROXY="http://127.0.0.1:$PROXY" CENTRAL_API_TOKEN="$TOKEN" DB="$WORK/local_api.db" URL="$URL" \
  "$PY" "$DIR/gensend.py" "$REPO"

echo; echo "== Kontrol af log"
grep -qF -- "$TOKEN" "$WORK"/*.log && echo "FEJL: token fundet i log" || echo "Token ikke i nogen log"
echo "Forbindelser gennem proxy: $(grep -c CONNECT "$WORK/proxy.log" || true)"
echo "Slut: $(date -u '+%Y-%m-%d %H:%M:%S') UTC"
