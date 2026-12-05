#!/usr/bin/env bash
# Usage from apps/web: bash scripts/security-check.sh /path/to/isolated-production-build
set -euo pipefail
umask 077
web=$(pwd -P)
build=$(realpath "${1:?Supply the isolated Next.js build directory}")
test -z "${DOCKER_HOST:-}"
test "$(docker context inspect "$(docker context show)" --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
node_image=smart-udlejningsskab-web:iteration2-check
pg_image=postgres:17-bookworm
sandbox=$(mktemp -d /dev/shm/skab-tests.XXXXXXXX)
trap 'rm -r -- "$sandbox"' EXIT
cp -r app components db drizzle lib public scripts tests proxy.ts next.config.ts package*.json tsconfig.json "$sandbox/"
mkdir "$sandbox/node_modules"
for package in "$web"/node_modules/* "$web/node_modules/.bin"; do
  ln -s "/deps/node_modules/${package##*/}" "$sandbox/node_modules/${package##*/}"
done
owner_pw=$(openssl rand -hex 32)
app_pw=$(openssl rand -hex 32)
export TEST_ADMIN_PASSWORD=$(openssl rand -hex 24)
export TEST_BORROWER_PASSWORD=$(openssl rand -hex 24)
export BETTER_AUTH_SECRET=$(openssl rand -hex 32)
pg=$(docker run --pull=never -d --network none --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB=skab -e POSTGRES_USER=skab_owner -e POSTGRES_PASSWORD="$owner_pw" -e SKAB_DB_PASSWORD="$app_pw" \
  -v "$web/../../infra/postgres/10-runtime-role.sh:/docker-entrypoint-initdb.d/10-runtime-role.sh:ro" "$pg_image")
trap 'docker rm -f "$pg" >/dev/null; rm -r -- "$sandbox"' EXIT
test "$(docker inspect --format '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$pg")" = "none 0"
for i in {1..60}; do
  if docker exec "$pg" pg_isready -qh 127.0.0.1; then break; fi
  sleep 1
done
psql_test() { docker exec -i "$pg" psql -Xq -v ON_ERROR_STOP=1 -U skab_owner -d "$1"; }
test "$(printf 'select count(*) from pg_tables where schemaname = '\''public'\'';' | docker exec -i "$pg" psql -XAtq -U skab_owner -d skab)" = 0
export TEST_OWNER_URL="postgres://skab_owner:$owner_pw@127.0.0.1/skab"
export TEST_APP_URL="postgres://skab_app:$app_pw@127.0.0.1/skab"
runner=(docker run --rm --pull=never --network "container:$pg" --cap-drop ALL --security-opt no-new-privileges
  -u "$(id -u):$(id -g)" -w /work -v "$sandbox:/work" -v "$web/node_modules:/deps/node_modules:ro")
"${runner[@]}" -e DATABASE_URL="$TEST_OWNER_URL" "$node_image" node scripts/ops.ts migrate
"${runner[@]}" "$node_image" node node_modules/vitest/vitest.mjs run
"${runner[@]}" -e TEST_OWNER_URL -e TEST_APP_URL -e TEST_ADMIN_PASSWORD "$node_image" node node_modules/vitest/vitest.mjs run

# Exercise the same custom-format backup and side-database restore used in staging.
docker exec "$pg" pg_dump -U skab_owner -d skab -Fc > "$sandbox/skab.dump"
docker exec -i "$pg" pg_restore -l < "$sandbox/skab.dump" > "$sandbox/skab.toc"
grep -q '__drizzle_migrations' "$sandbox/skab.toc"
docker exec "$pg" createdb -U skab_owner -O skab_owner skab_restore
docker exec -i "$pg" pg_restore --exit-on-error --single-transaction -U skab_owner -d skab_restore < "$sandbox/skab.dump"
snapshots='select (select count(*) from drizzle.__drizzle_migrations), (select count(*) from cabinet_observations), (select count(*) from rfid_receipts)'
before=$(docker exec "$pg" psql -XAtq -U skab_owner -d skab -c "$snapshots")
after=$(docker exec "$pg" psql -XAtq -U skab_owner -d skab_restore -c "$snapshots")
test "$before" = "$after"
echo "Restore OK: migration ledger, cabinet observations and RFID receipts preserved."

# An independent legacy schema with a real test credential and loan.
docker exec "$pg" createdb -U skab_owner skab_upgrade
psql_test skab_upgrade < drizzle/0000_initial.sql
psql_test skab_upgrade < drizzle/0001_runtime_grants.sql
psql_test skab_upgrade <<'SQL'
insert into users (id,name,email,role) values ('00000000-0000-4000-8000-000000000001','<audit-text>','legacy@example.test','admin');
insert into users (id,name,email) values ('00000000-0000-4000-8000-000000000002','Testlåner','reader@example.test');
with gear as (insert into equipment(name,category) values ('Fixture','Test') returning id)
insert into loans(user_id,equipment_id,due_at) select '00000000-0000-4000-8000-000000000001',id,now()+interval '1 day' from gear;
SQL
"${runner[@]}" -i -e DATABASE_URL="${TEST_OWNER_URL%/*}/skab_upgrade" -e TEST_ADMIN_PASSWORD -e TEST_BORROWER_PASSWORD "$node_image" node --input-type=module <<'JS'
import postgres from "postgres";
import { hashPassword } from "better-auth/crypto";
const db = postgres(process.env.DATABASE_URL);
const id = "00000000-0000-4000-8000-000000000001";
try {
  await db`insert into auth_accounts(user_id, account_id, provider_id, password) values
    (${id}, ${id}, 'credential', ${await hashPassword(process.env.TEST_ADMIN_PASSWORD)})`;
  const reader = "00000000-0000-4000-8000-000000000002";
  await db`insert into auth_accounts(user_id, account_id, provider_id, password) values
    (${reader}, ${reader}, 'credential', ${await hashPassword(process.env.TEST_BORROWER_PASSWORD)})`;
} finally { await db.end(); }
JS
psql_test skab_upgrade < drizzle/0002_user_administration.sql
psql_test skab_upgrade < drizzle/0003_pi_observations.sql
psql_test skab_upgrade < drizzle/0004_esp32_observations.sql
psql_test skab_upgrade < drizzle/0005_cabinet_monitoring.sql
psql_test skab_upgrade < drizzle/0006_rfid_station.sql
psql_test skab_upgrade < drizzle/0007_rfid_test_mode.sql
psql_test skab_upgrade < drizzle/0008_cabinet_control.sql
test "$(docker exec "$pg" psql -XAtq -U skab_owner -d skab_upgrade -c 'select count(*) from loans join users on users.id=loans.user_id where users.active')" = 1
export RFID_UID_SECRET=$(openssl rand -hex 32)
export TEST_RFID_SESSION=00000000-0000-4000-8000-000000000003
export TEST_RFID_EXPIRED=00000000-0000-4000-8000-000000000004
TEST_RFID_TOKEN=$("${runner[@]}" --log-driver none -e DATABASE_URL="${TEST_OWNER_URL%/*}/skab_upgrade" \
  "$node_image" node scripts/ops.ts rfid-station-token enroller-01)
export TEST_RFID_TOKEN
psql_test skab_upgrade <<SQL
insert into rfid_jobs (id, station_id, user_id, admin_id, created_at, expires_at, state) values
  ('$TEST_RFID_SESSION', 'enroller-01', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001',
   now(), date_trunc('second', now()) + interval '60 seconds', 'pending'),
  ('$TEST_RFID_EXPIRED', 'enroller-01', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001',
   now() - interval '2 minutes', now() - interval '1 minute', 'expired');
SQL
test -f "$build/.next/BUILD_ID"
"${runner[@]}" -v "$build/.next:/work/.next:ro" -e DATABASE_URL="${TEST_APP_URL%/*}/skab_upgrade" \
  -e TEST_RFID_TOKEN -e TEST_RFID_SESSION -e TEST_RFID_EXPIRED -e RFID_UID_SECRET \
  -e BETTER_AUTH_URL=http://127.0.0.1:3000 -e TEST_ADMIN_PASSWORD -e TEST_BORROWER_PASSWORD -e BETTER_AUTH_SECRET -e NEXT_TELEMETRY_DISABLED=1 \
  "$node_image" sh -ec 'node node_modules/next/dist/bin/next start -H 127.0.0.1 >/dev/null 2>&1 & server=$!; trap "kill $server" EXIT; node scripts/security-http.mjs'


# A separately applied historical RFID-first 0004 must stop before any DDL.
docker exec "$pg" createdb -U skab_owner skab_rfid_first
mkdir -p "$sandbox/rfid-first/meta"
cp drizzle/000[0-3]*.sql "$sandbox/rfid-first/"
cp drizzle/0006_rfid_station.sql "$sandbox/rfid-first/0004_rfid_station.sql"
node --input-type=module - "$sandbox" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json"));
journal.entries.splice(4, Infinity, { idx: 4, version: "7", when: 1796217718435, tag: "0004_rfid_station", breakpoints: true });
writeFileSync(process.argv[2] + "/rfid-first/meta/_journal.json", JSON.stringify(journal));
JS
old_rfid_url="${TEST_OWNER_URL%/*}/skab_rfid_first"
"${runner[@]}" -e DATABASE_URL="$old_rfid_url" -e MIGRATIONS_FOLDER=/work/rfid-first "$node_image" node scripts/ops.ts migrate
failure=$( "${runner[@]}" -e DATABASE_URL="$old_rfid_url" "$node_image" node scripts/ops.ts migrate 2>&1 ) && exit 1
[[ "$failure" == *"migrationshistorik afviger"* ]]
test "$(docker exec "$pg" psql -XAtq -U skab_owner -d skab_rfid_first -c 'select count(*) from drizzle.__drizzle_migrations')" = 5
echo "Migration guard OK: historical RFID-first branch rejected without DDL."
