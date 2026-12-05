# Staged Azure rollout for PR #84

Run these commands on the approved Azure staging VM as the current Compose operator. They target the existing `skab-pi-dev` project, its private PostgreSQL container and its established HTTPS ingress. DB inspection before the PR update confirmed `0004_esp32_observations` as the last applied migration. Keep the existing environment file, reverse proxy, firewall, TLS, users and tokens. Run each block in the same Bash session after approval.

## Fetch and verify the release

Enter the full head SHA approved from PR #84 when prompted. This worktree supplies the build context and Compose configuration without changing the existing checkout.

```bash
set -euo pipefail
umask 077
cd /home/kalle/Skab
git fetch origin refs/pull/84/head
read -r -p 'Approved PR #84 head SHA: ' approved_sha
[[ "$approved_sha" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse FETCH_HEAD)" = "$approved_sha"
release_dir=$(mktemp -d "$HOME/Skab-staging.XXXXXX")
git worktree add --detach "$release_dir" "$approved_sha"

state_dir="$HOME/.config/skab/pi-dev"
project=skab-pi-dev
env_file="$state_dir/compose.env"
override="$state_dir/compose.override.yaml"
test -f "$env_file"
test -f "$override"
dc() {
  sudo --preserve-env=WEB_IMAGE docker compose --env-file "$env_file" \
    --project-directory /home/kalle/Skab -p "$project" \
    -f "$release_dir/compose.yaml" -f "$override" --profile ops "$@"
}
test_config() { dc config --quiet; }
test_config
db_id=$(dc ps -q db)
old_web_id=$(dc ps -q web)
test -n "$db_id"
test -n "$old_web_id"
dc exec -T db pg_isready -h 127.0.0.1 -U skab_owner -d skab

stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup_dir="$state_dir/backup-$stamp"
install -d -m 700 "$backup_dir"
rollback_image="skab-pi-dev:rollback-$stamp"
sudo docker image tag "$(sudo docker inspect --format '{{.Image}}' "$old_web_id")" "$rollback_image"
printf '%s\n' "$rollback_image" > "$backup_dir/rollback-image"
git -C "$release_dir" rev-parse HEAD > "$backup_dir/release-sha"
```

## Backup, migration and web update

The archive contains users, sessions, inventory, observation data and migration metadata. Keep it private. The check compares applied timestamps and hashes before migration. For a database that has separately applied an RFID `0004`, stop and plan a forward-only reconciliation on a restored copy. Do not edit the database journal or replay 0006 on that lineage.

```bash
dc exec -T db pg_dump -U skab_owner -d skab -Fc > "$backup_dir/skab.dump"
test -s "$backup_dir/skab.dump"
dc exec -T db pg_restore -l < "$backup_dir/skab.dump" > "$backup_dir/skab.toc"
grep -q '__drizzle_migrations' "$backup_dir/skab.toc"
sha256sum "$backup_dir/skab.dump" > "$backup_dir/skab.dump.sha256"

export WEB_IMAGE="skab-pi-dev:pr84-${approved_sha:0:12}"
sudo docker build --tag "$WEB_IMAGE" "$release_dir/apps/web"
dc run --rm --no-deps -T ops verify-migrations
dc run --rm --no-deps -T ops migrate
dc run --rm --no-deps -T ops verify-migrations
```

Preserve an existing `RFID_UID_SECRET` exactly. If this staging database has never enrolled RFID and the setting is absent, use the following optional block to provision a stable key. If the setting exists but is empty, the staging owner should use the existing protected configuration workflow to enter the initial key. Cabinet monitoring works with the setting unset, and RFID enrollment fails closed.

```bash
read -r -p 'For first-time provisioning on an unused RFID database, type PROVISION. Otherwise press Enter: ' provision
if [[ "$provision" == PROVISION ]]; then
  ! grep -Eq '^[[:space:]]*RFID_UID_SECRET[[:space:]]*=' "$env_file" || {
    echo 'RFID_UID_SECRET is already configured in the environment file.'
    exit 1
  }
  test "$(dc exec -T db psql -X -At -v ON_ERROR_STOP=1 -U skab_owner -d skab \
    -c 'SELECT NOT EXISTS (SELECT 1 FROM rfid_uid_config) AND NOT EXISTS (SELECT 1 FROM rfid_tags)')" = t
  cp -p "$env_file" "$backup_dir/compose.env.before-rfid"
  chmod 600 "$backup_dir/compose.env.before-rfid"
  rfid_initial_key=$(openssl rand -hex 32)
  printf '\nRFID_UID_SECRET=%s\n' "$rfid_initial_key" >> "$env_file"
  unset rfid_initial_key
fi
test_config
dc up -d --no-deps --no-build --wait --wait-timeout 60 web
```

Keep existing RFID station credentials and the Pi bearer token.

## Health checks

```bash
dc ps db web
dc exec -T db psql -X -v ON_ERROR_STOP=1 -U skab_owner -d skab -c \
  "SELECT to_regclass('public.cabinet_observations'), to_regclass('public.rfid_receipts');"
read -r -p 'Existing staging HTTPS base URL: ' staging_url
[[ "$staging_url" == https://* ]]
staging_url=${staging_url%/}
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 10 "$staging_url/login" -o /dev/null
test "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$staging_url/api/admin/skabe")" = 401
test "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' \
  "$staging_url/api/rfid/stations/enroller-01/pending")" = 401
test "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST \
  "$staging_url/api/pi/haendelser")" = 401
```

Sign in with the existing staging administrator. Confirm cabinet monitoring and RFID enrollment can be opened, borrower access is denied, and existing loans are visible. Use a designated test borrower and station for the physical acceptance flow. Verify the SHA and image tag against the approved release record. Keep the Pi on its existing build until its rollout is approved. [Physical acceptance checklist](MQTT-firmware.md#fysisk-accept-med-installeret-firmware)

## Rollback

Return the web service to its captured image. This keeps the additive migrations and all writes made since the backup.

```bash
export WEB_IMAGE=$(cat "$backup_dir/rollback-image")
dc up -d --no-deps --no-build --wait --wait-timeout 60 web
dc ps db web
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 10 "$staging_url/login" -o /dev/null
```

The previous web version ignores the RFID schema. If rolling back an API that lacks schema 3 while the new Pi is running, set `CENTRAL_API_SCHEMA3=0` on Pi before reconnecting it. Use a side database for a restore drill or to recover from a database problem. Replacing the active database from an archive is a separate approved cutover because it can lose later writes.

```bash
sha256sum -c "$backup_dir/skab.dump.sha256"
restore_db="skab_restore_$(date -u +%Y%m%d%H%M%S)"
dc exec -T db createdb -U skab_owner -O skab_owner "$restore_db"
dc exec -T db pg_restore --exit-on-error --single-transaction -U skab_owner \
  -d "$restore_db" < "$backup_dir/skab.dump"
dc exec -T db psql -X -v ON_ERROR_STOP=1 -U skab_owner -d "$restore_db" -c \
  "SELECT count(*) FROM drizzle.__drizzle_migrations;"
```
