#!/usr/bin/env bash
# Isolated full MQTT -> Pi -> HTTP -> PostgreSQL test. Requires Node 22,
# local Python test deps, Docker, Mosquitto and mosquitto_passwd.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
root=$PWD
command -v "${TEST_MOSQUITTO:-mosquitto}" >/dev/null
command -v "${TEST_MOSQUITTO_PASSWD:-mosquitto_passwd}" >/dev/null
command -v openssl >/dev/null
if [[ $(id -u) != 0 && ! -w /var/run/docker.sock ]]; then
  dockerctl=(sudo -n docker)
else
  dockerctl=(docker)
fi
owner_pw=$(openssl rand -hex 32)
app_pw=$(openssl rand -hex 32)
export BETTER_AUTH_SECRET=$(openssl rand -hex 32)
export RFID_UID_SECRET=$(openssl rand -hex 32)
export CABINET_TEST_TOKEN=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
pg=$("${dockerctl[@]}" run --pull=never -d --rm -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB=skab -e POSTGRES_USER=skab_owner -e POSTGRES_PASSWORD="$owner_pw" \
  -e SKAB_DB_PASSWORD="$app_pw" -v "$root/infra/postgres/10-runtime-role.sh:/docker-entrypoint-initdb.d/10-runtime-role.sh:ro" postgres:17-bookworm)
server=
log=$(mktemp)
trap 'if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; fi; "${dockerctl[@]}" stop "$pg" >/dev/null 2>&1 || true; rm -- "$log"' EXIT
for i in {1..45}; do
  if "${dockerctl[@]}" exec "$pg" pg_isready -qh 127.0.0.1 > /dev/null 2>&1; then break; fi
  [[ "$i" != 45 ]] || exit 1
  sleep 1
done
"${dockerctl[@]}" exec "$pg" createdb -U skab_owner skab_control_mqtt
pg_port=$("${dockerctl[@]}" port "$pg" 5432/tcp | awk -F: 'NR == 1 {print $NF}')
export TEST_CONTROL_OWNER_URL="postgres://skab_owner:$owner_pw@127.0.0.1:$pg_port/skab_control_mqtt"
export DATABASE_URL="postgres://skab_app:$app_pw@127.0.0.1:$pg_port/skab_control_mqtt"
test_port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export CABINET_TEST_WEB_URL="http://127.0.0.1:$test_port"
export BETTER_AUTH_URL="$CABINET_TEST_WEB_URL"

cd "$root/apps/web"
DATABASE_URL="$TEST_CONTROL_OWNER_URL" npm run db:migrate
node --disable-warning=ExperimentalWarning tests/cabinet-mqtt-fixture.ts seed
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$test_port" > "$log" 2>&1 &
server=$!
for i in {1..30}; do
  if curl --silent --fail "$CABINET_TEST_WEB_URL/login" >/dev/null; then break; fi
  [[ "$i" != 30 ]] || { cat "$log" >&2; exit 1; }
  sleep 1
done
test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$CABINET_TEST_WEB_URL/api/pi/skabsstyring")" = 401
cd "$root"
PYTHONPATH="$root/services/local-api" "${CABINET_TEST_PYTHON:-python3}" -m pytest -q -rs \
  services/local-api/tests/test_cabinet_gateway.py
