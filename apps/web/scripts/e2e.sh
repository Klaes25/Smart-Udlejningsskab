#!/usr/bin/env bash
# Playwright-test af webappen mod en tom, midlertidig PostgreSQL 17.
# Brug fra apps/web: bash scripts/e2e.sh [ekstra argumenter til playwright test]
#
# Scriptet rører ikke driftsdata: databasen ligger i hukommelsen (tmpfs) i en ny container,
# som kun lytter på 127.0.0.1 og slettes bagefter. Adgangskoder og secrets laves tilfældigt
# for hver kørsel og skrives ikke ud.
set -euo pipefail
cd "$(dirname "$0")/.."

pg_image=postgres:17-bookworm
owner_pw=$(openssl rand -hex 32)
app_pw=$(openssl rand -hex 32)

pg=$(docker run --pull=never -d --rm -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB=skab -e POSTGRES_USER=skab_owner -e POSTGRES_PASSWORD="$owner_pw" -e SKAB_DB_PASSWORD="$app_pw" \
  -v "$PWD/../../infra/postgres/10-runtime-role.sh:/docker-entrypoint-initdb.d/10-runtime-role.sh:ro,z" "$pg_image")
trap 'docker rm -f "$pg" >/dev/null' EXIT

# Init-scriptet genstarter PostgreSQL én gang. Vent, til runtime-rollen findes.
for i in {1..60}; do
  if docker exec "$pg" psql -XAtq -U skab_owner -d skab -c "select 1 from pg_roles where rolname = 'skab_app'" 2>/dev/null | grep -q 1 \
    && docker exec "$pg" pg_isready -qh 127.0.0.1; then break; fi
  [[ $i == 60 ]] && { echo "PostgreSQL startede ikke" >&2; exit 1; }
  sleep 1
done
port=$(docker port "$pg" 5432/tcp | head -1 | sed 's/.*://')
owner_url="postgres://skab_owner:$owner_pw@127.0.0.1:$port/skab"

# Sikkerhedsnet: databasen skal være tom, før testene opretter noget.
test "$(docker exec "$pg" psql -XAtq -U skab_owner -d skab -c "select count(*) from pg_tables where schemaname = 'public'")" = 0

DATABASE_URL="$owner_url" node --disable-warning=ExperimentalWarning scripts/ops.ts migrate

export E2E_ISOLATED=1
export E2E_ADMIN_EMAIL=e2e-admin@example.test
E2E_ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=\n')
export E2E_ADMIN_PASSWORD
printf '%s' "$E2E_ADMIN_PASSWORD" | DATABASE_URL="$owner_url" \
  node --disable-warning=ExperimentalWarning scripts/ops.ts create-admin "$E2E_ADMIN_EMAIL" "E2E Administrator"

# Et testskab med token, så testene kan sende hændelser ad samme vej som Pi-tjenesten.
E2E_CABINET_TOKEN=$(DATABASE_URL="$owner_url" node --disable-warning=ExperimentalWarning scripts/ops.ts cabinet-token skab1 "E2E-skab")
export E2E_CABINET_TOKEN
E2E_RFID_TOKEN=$(DATABASE_URL="$owner_url" node --disable-warning=ExperimentalWarning scripts/ops.ts rfid-station-token e2e-enroller)
RFID_UID_SECRET=$(openssl rand -hex 32)
export E2E_RFID_TOKEN RFID_UID_SECRET
export RFID_TEST_MODE="${RFID_TEST_MODE:-true}"
export CABINET_TRAINING=1

npx next build >/dev/null

# Webappen bruger runtime-rollen ligesom i drift, ikke ejerrollen.
export DATABASE_URL="postgres://skab_app:$app_pw@127.0.0.1:$port/skab"
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
export BETTER_AUTH_SECRET
npx playwright test "$@"
