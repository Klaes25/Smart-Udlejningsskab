# Pi-opdatering til Rinus · PR #84

Kør på skabets Raspberry Pi efter godkendelse. Brug samme Bash-session til alle blokke. Du skal kende det godkendte commit fra PR #84, det eksisterende skabsnavn, firmware-ID og ESP32'ens MQTT-bruger. Brug den eksisterende GitHub-adgang og de installerede systemd-tjenester.

## 1. Find installationen og tag backup

```bash
set -euo pipefail
umask 077
api=udlaansskab-local-api.service
camera=udlaansskab-kamera.service
workdir=$(systemctl show -p WorkingDirectory --value "$api")
pid=$(systemctl show -p MainPID --value "$api")
test -d "$workdir"
test "$pid" -gt 0
repo=$(git -C "$workdir" rev-parse --show-toplevel)
cd "$repo"
test -z "$(git status --porcelain --untracked-files=no)"
previous_sha=$(git rev-parse HEAD)
camera_active=0
if systemctl is-active --quiet "$camera"; then camera_active=1; fi

acl=/etc/mosquitto/udlaansskab.acl
profile=/etc/udlaansskab/pr84-monitoring.env
drop_in=90-pr84-monitoring.conf
sudo test -f "$acl"
sudo test ! -e "$profile"
sudo test ! -e "/etc/systemd/system/$api.d/$drop_in"
sudo test ! -e "/etc/systemd/system/$camera.d/$drop_in"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="$HOME/skab-pi-backup-$stamp"
mkdir -m 700 "$backup"
printf '%s\n' "$previous_sha" > "$backup/previous-sha"
sudo cat "$acl" > "$backup/mosquitto.acl"
read -r acl_uid acl_gid acl_mode < <(sudo stat -c '%u %g %a' "$acl")

sudo python3 - "$pid" "$workdir" "$backup/local_api.sqlite3" > "$backup/sqlite-path" <<'PY'
from pathlib import Path
import sqlite3
import sys

pid, workdir, output = sys.argv[1:]
environ = dict(item.split(b"=", 1) for item in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0") if b"=" in item)
db = (Path(workdir) / environ.get(b"LOCAL_API_DB", b"data/local_api.db").decode()).resolve(strict=True)
with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as src, sqlite3.connect(output) as backup:
    src.backup(backup)
    if backup.execute("PRAGMA quick_check").fetchone() != ("ok",):
        raise SystemExit("SQLite-backuppen kunne ikke valideres")
print(db)
PY
sudo chmod 600 "$backup/local_api.sqlite3"
printf 'Backup og rollback ligger i %s\n' "$backup"
```

Backupen skriver alene til en ny, privat fil. Systemd, brokerens passwordfil, certifikater, CA, Pi-token og Wi-Fi er stadig på deres eksisterende placeringer.

## 2. Hent det godkendte commit og klargør ACL

```bash
git fetch origin refs/pull/84/head
read -r -p 'Godkendt fuld SHA for PR #84: ' release_sha
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse FETCH_HEAD)" = "$release_sha"

read -r -p 'Eksisterende skabsnavn, fx skab1: ' skab
read -r -p 'Eksisterende ESP32 firmware-ID, fx 01: ' locker_id
read -r -p 'Eksisterende ESP32 MQTT-bruger, fx esp32-skab1 eller locker-01: ' mqtt_user
[[ "$skab" =~ ^[a-z0-9_]{1,32}$ && "$locker_id" =~ ^[a-z0-9_]{1,32}$ ]]
[[ "$mqtt_user" == "esp32-$skab" || "$mqtt_user" == "locker-$locker_id" ]]
sudo grep -q "^$mqtt_user:" /etc/mosquitto/udlaansskab.passwd

git show "$release_sha:infra/raspberry-pi/mosquitto/udlaansskab.acl.in" |
  sed -e "s|@SKAB@|$skab|g" -e "s|@ESP32_ID@|$locker_id|g" -e "s|@ESP32_USER@|$mqtt_user|g" \
  > "$backup/mosquitto.acl.candidate"
diff -u "$backup/mosquitto.acl" "$backup/mosquitto.acl.candidate" || test "$?" -eq 1
```

Kontrollér diffen. Hvis jeres ACL har egne konti eller rettigheder til andet udstyr, så overfør de nødvendige eksakte skabstopics til den eksisterende ACL i en særskilt kandidat. Brugeren `pi-local-api` må læse klima for det ene firmware-ID, og kun den valgte ESP32-bruger må skrive det. Brug først næste blok, når den gennemgåede fil er den ønskede kandidat. Hvis firmwareprofilen kun understøtter plaintext, så behold TLS og afvent fysisk adgang til sikker konfiguration.

## 3. Opdatér brokerens ACL og Pi-tjenesterne

Svar `1` når den nye centrale API er aktiv. Svar `0` hvis Pi opdateres først mod en API uden schema 3. I tilstand `0` ligger schema 3-målinger fortsat i SQLite, og tidligere aftalte hændelser sendes videre.

```bash
read -r -p 'Schema 3 aktivt i central API? Skriv 1 eller 0: ' schema3
[[ "$schema3" == 0 || "$schema3" == 1 ]]
read -r -p 'Skriv INSTALLER for at bruge den gennemgåede ACL: ' accept_acl
test "$accept_acl" = INSTALLER
git switch --detach "$release_sha"

printf 'ESP32_LOCKER_ID=%s\nCENTRAL_API_SCHEMA3=%s\n' "$locker_id" "$schema3" |
  sudo install -m 640 -o root -g root /dev/stdin "$profile"
add_profile() {
  local unit=$1
  sudo install -d -m 755 "/etc/systemd/system/$unit.d"
  printf '[Service]\nEnvironmentFile=%s\n' "$profile" |
    sudo install -m 644 -o root -g root /dev/stdin "/etc/systemd/system/$unit.d/$drop_in"
}
add_profile "$api"
if [[ "$camera_active" == 1 ]]; then add_profile "$camera"; fi

sudo install -m "$acl_mode" -o "$acl_uid" -g "$acl_gid" "$backup/mosquitto.acl.candidate" "$acl"
sudo systemctl daemon-reload
sudo systemctl reload mosquitto.service || sudo systemctl restart mosquitto.service
sudo systemctl restart "$api"
if [[ "$camera_active" == 1 ]]; then sudo systemctl restart "$camera"; fi

systemctl is-active mosquitto.service "$api"
if [[ "$camera_active" == 1 ]]; then systemctl is-active "$camera"; fi
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 5 http://127.0.0.1:8000/health
```

Kontrollér at `mqtt.forbundet` er sand. Når Azure er opdateret, kan du sætte aftalen til schema 3 og genstarte API'et med følgende kommandoer. Indstillingerne ligger i den nye profil. De eksisterende miljøfiler og deres hemmeligheder er stadig på plads.

```bash
printf 'ESP32_LOCKER_ID=%s\nCENTRAL_API_SCHEMA3=1\n' "$locker_id" |
  sudo install -m 640 -o root -g root /dev/stdin "$profile"
sudo systemctl restart "$api"
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 5 http://127.0.0.1:8000/health
```

Bed Azure-ansvarlig bekræfte heartbeat og faldende antal ventende observationer efter genforbindelse. Følg en live-måling fra den installerede ESP32, hvis den sender klima. Behold samme enhedssoftware, CA og login under prøven. [Fysisk tjekliste](MQTT-firmware.md#fysisk-accept-med-installeret-firmware)

## 4. Rul Pi tilbage hvis nødvendigt

Kør i samme session. Ved en ny session sættes `repo` og `backup` til stierne fra trin 1, og tjenestenavne, ACL-ejer/mode og kameraets tidligere aktive status kontrolleres før rollback. SQLite beholdes normalt, så målinger, som blev køet efter backup, stadig findes.

```bash
previous_sha=$(cat "$backup/previous-sha")
if ! git -C "$repo" show "$previous_sha:services/local-api/local_api/udbakke.py" | grep 'ESP32_TELEMETRI' > /dev/null; then
  sudo python3 - "$(cat "$backup/sqlite-path")" <<'PY'
from pathlib import Path
import sqlite3
import sys

uri = Path(sys.argv[1]).as_uri() + "?mode=ro"
with sqlite3.connect(uri, uri=True) as conn:
    pending = conn.execute("SELECT EXISTS (SELECT 1 FROM haendelser WHERE videresendt = 0 "
                           "AND emne IN ('status', 'state', 'climate'))").fetchone()[0]
if pending:
    raise SystemExit("Behold den nye Pi-afsender i kompatibilitetstilstand. Den gamle kan ikke læse den ventende schema 3-kø.")
PY
fi
git -C "$repo" switch --detach "$previous_sha"
sudo install -m "$acl_mode" -o "$acl_uid" -g "$acl_gid" "$backup/mosquitto.acl" "$acl"
sudo rm -f "/etc/systemd/system/$api.d/$drop_in" "/etc/systemd/system/$camera.d/$drop_in" "$profile"
sudo systemctl daemon-reload
sudo systemctl reload mosquitto.service || sudo systemctl restart mosquitto.service
sudo systemctl restart "$api"
if [[ "$camera_active" == 1 ]]; then sudo systemctl restart "$camera"; fi
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 5 http://127.0.0.1:8000/health
```

Brug SQLite-backuppen ved en særskilt godkendt gendannelse. Kontrollér en kopi med `PRAGMA quick_check` før en eventuel udskiftning af den aktive fil. En ældre backup kan mangle målinger fra tiden efter backupen.
