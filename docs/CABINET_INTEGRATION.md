# SmartLocker V3 · udrulning efter review

Azure har den holdbare autorisation, journal og udlånsregistrering. Pi er den
lokale gateway og gemmer hver journalbesked i den eksisterende SQLite-database,
før den kontakter Azure. ESP32 beholder sit køhoved, indtil den får den
tilhørende kvittering. Gatewayen åbner kun adgang, når både Azure og en frisk
kameratjeneste har svaret, og ESP32 selv melder en lukket låge, tom journal og
klar låsestyring. Prototypen har ét administrativt tilknyttet udstyr pr. skab
med et standardudlån på 24 timer. [Beskeder og fejltilstande](MQTT.md#adgang-kamera-og-afstemning)

## Azure · klargør web før Pi

Brug det reviewede commit og de eksisterende Compose-overrides på testserveren.
Kør den beskyttede backup, migrationskontrol, migration og udskiftning af
webcontaineren fra [Azure-runbooken](AZURE_STAGED_ROLLOUT.md). Anvend
migrationerne frem til `0008_cabinet_control`. For prototypen med allerede
udrullet RFID-testtilstand skal hash for 0007 matche før migrering.
Behold den eksisterende `RFID_UID_SECRET`, Pi-token, HTTPS-ingress og
den nuværende værdi for `RFID_TEST_MODE`.

Efter migration køres følgende i den samme Compose-session med ejerforbindelse.
`udstyr_id` er UUID fra adressen på udstyrets detaljeside i dashboardet.
Kameraklassen skal være et eksakt navn fra Pi'ens aktuelle model, fx `usb_stik`
hvis det er den trænede klasse for udstyret. Modellen skal også indeholde `tom`.

```bash
read -r -p 'Eksisterende skabsnavn, fx skab1: ' skab
read -r -p 'Udstyrets UUID fra dashboardet: ' udstyr_id
read -r -p 'Udstyrets eksakte kameraklasse: ' kameraklasse
dc run --rm --no-deps -T ops cabinet-assignment "$skab" "$udstyr_id" "$kameraklasse"
dc run --rm --no-deps -T ops verify-migrations
curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}\n' \
  -X POST 'https://skab-dash.swedencentral.cloudapp.azure.com:8443/api/pi/skabsstyring'
```

Det sidste kald skal give `401`. Brug standard webrollback i runbooken, hvis
der er fejl. Behold migrationsdata og nye udlån, journalposter og audit.
Ved et skift tilbage til en udgave uden styrings-API skal Pi's styring først
slås fra med rollback nedenfor.

## Raspberry Pi · backup og ACL

Rinus kører blokkene efter review i samme Bash-session på skabets Raspberry Pi.
Brug den eksisterende GitHub-adgang og de installerede tjenester. Gennemfør
opdateringen i et vindue med lukket låge og under fysisk opsyn.

```bash
set -euo pipefail
umask 077
api=udlaansskab-local-api.service
camera=udlaansskab-kamera.service
acl=/etc/mosquitto/udlaansskab.acl
profile=/etc/udlaansskab/cabinet-control.env
drop=/etc/systemd/system/"$api".d/95-cabinet-control.conf
workdir=$(systemctl show -p WorkingDirectory --value "$api")
pid=$(systemctl show -p MainPID --value "$api")
camera_pid=$(systemctl show -p MainPID --value "$camera")
test "$pid" -gt 0
repo=$(git -C "$workdir" rev-parse --show-toplevel)
cd "$repo"
test -z "$(git status --porcelain --untracked-files=no)"
sudo test -f "$acl"
sudo test ! -e "$profile"
sudo test ! -e "$drop"
backup=$(mktemp -d "$HOME/skab-cabinet-control.XXXXXXXX")
git rev-parse HEAD > "$backup/previous-sha"
read -r acl_uid acl_gid acl_mode < <(sudo stat -c '%u %g %a' "$acl")
printf '%s %s %s\n' "$acl_uid" "$acl_gid" "$acl_mode" > "$backup/acl-mode"
sudo cat "$acl" > "$backup/mosquitto.acl"
printf '%s\n' "$camera_pid" > "$backup/camera-pid"

sudo python3 - "$pid" "$camera_pid" "$workdir" "$backup" <<'PY'
from pathlib import Path
import os
import sqlite3
import sys

pid, camera, workdir, output = sys.argv[1:]
os.umask(0o077)
environ = dict(field.split(b"=", 1) for field in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0") if b"=" in field)
targets = {"local-api": Path(workdir) / environ.get(b"LOCAL_API_DB", b"data/local_api.db").decode()}
if int(camera):
    base = Path(f"/proc/{camera}/cwd").resolve(strict=True)
    args = [part.decode() for part in Path(f"/proc/{camera}/cmdline").read_bytes().split(b"\0")]
    file = args[args.index("--db") + 1] if "--db" in args else next((a[5:] for a in args if a.startswith("--db=")), "data/udlaan.db")
    targets["camera"] = base / file
for name, source in targets.items():
    if name == "camera" and not source.exists():
        continue
    source = source.resolve(strict=True)
    dest = Path(output) / f"{name}.sqlite3"
    with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as original, sqlite3.connect(dest) as copy:
        original.backup(copy)
        if copy.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise SystemExit(f"Backup af {name} bestod ikke quick_check")
    print(f"SQLite-backup af {name} verificeret")
PY
printf 'Backup: %s\n' "$backup"
git fetch origin refs/heads/feature/cabinet-integration-fix
read -r -p 'Godkendt fuld SHA fra PR: ' release_sha
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse FETCH_HEAD)" = "$release_sha"
read -r -p 'Eksisterende skabsnavn, fx skab1: ' skab
read -r -p 'Eksisterende ESP32 firmware-ID, fx 01: ' locker_id
read -r -p 'Eksisterende ESP32 MQTT-bruger: ' mqtt_user
[[ "$skab" =~ ^[a-z0-9_]{1,32}$ && "$locker_id" =~ ^[a-z0-9_]{1,32}$ && "$mqtt_user" =~ ^[A-Za-z0-9_-]+$ ]]
sudo awk -F: -v user="$mqtt_user" '$1 == user { found=1 } END { exit !found }' /etc/mosquitto/udlaansskab.passwd

git show "$release_sha:infra/raspberry-pi/mosquitto/udlaansskab.acl.in" |
  sed -e "s|@SKAB@|$skab|g" -e "s|@ESP32_ID@|$locker_id|g" -e "s|@ESP32_USER@|$mqtt_user|g" \
  > "$backup/mosquitto.acl.candidate"
diff -u "$backup/mosquitto.acl" "$backup/mosquitto.acl.candidate" || test "$?" -eq 1
```

Bevar særskilte brugere og rettigheder for andet udstyr ved at indarbejde
dem i kandidaten før installation. Gennemse wildcard-rettigheder. Ingen
anden MQTT-konto må kunne publicere adgangsbeslutning, gendannelse eller
billedresultat på gatewayens vegne. Udrulningen skal bruge de eksisterende
passwordfiler, certifikater og CA. Kør først næste blok, når Azure er klar.

```bash
read -r -p 'Skriv INSTALLER efter godkendelse af ACL og Azure: ' accept
test "$accept" = INSTALLER
git switch --detach "$release_sha"

printf 'CABINET_CONTROL=1\n' | sudo install -m 640 -o root -g root /dev/stdin "$profile"
sudo install -d -m 755 "$(dirname "$drop")"
printf '[Service]\nEnvironmentFile=%s\n' "$profile" | sudo install -m 644 -o root -g root /dev/stdin "$drop"
sudo install -m "$acl_mode" -o "$acl_uid" -g "$acl_gid" "$backup/mosquitto.acl.candidate" "$acl"

sudo systemctl daemon-reload
sudo systemctl reload mosquitto.service || sudo systemctl restart mosquitto.service
sudo systemctl restart "$api"
if [[ "$camera_pid" -gt 0 ]]; then sudo systemctl restart "$camera"; fi
systemctl is-active mosquitto.service "$api"
if [[ "$camera_pid" -gt 0 ]]; then systemctl is-active "$camera"; fi
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-all-errors \
  --max-time 5 http://127.0.0.1:8000/health
sudo journalctl -u "$api" -u "$camera" --since '2 minutes ago' --no-pager
```

## Verificér og afstem fysisk

1. Åbn **Administration → Skabe → Afstem skab**. Bekræft at temperatur,
   låge og Pi/ESP32-kontakt stadig opdateres i oversigten. Tjek
   skabsstyringens journal og at den oprindelige tæller falder, efter at de
   enkelte hændelser er gemt. Hvis køen standser ved en historisk bekræftelse,
   skal posten vises **Til afstemning**.
2. Kontrollér fysisk udstyr, låge og låseposition. Vælg udstyrets placering.
   Hvis det er ude af skabet, vælg den dokumenterede låner. Gem en kort
   afstemningsnote. Ved et ukendt udlån eller ukendt låseposition afventes
   reel afklaring. Et gammelt positivt journalresultat får først en
   commit-kvittering efter den relevante manuelle afstemning.
3. Opdatér siden igen ved nul journalposter. Afslut gendannelse med den
   aktuelle status, og bekræft **Klar** og journal **0** efter ESP32 har
   sendt sin `recovery_resolved`. Kommandoen kan alene afklare tilstand.
4. Afprøv en gyldig og en ugyldig testbrik med kamera og operatør til
   stede. Verificér én fysisk åbning og ét udlån efter afsluttet
   kameraforløb, derefter én aflevering. Bekræft rigtig modelklasse,
   journal-ID og audit på dashboardet. Ved lukket låge kan
   `lock_ready:true` stadig ikke bruges som låsepositionsmåling.

## Pi-rollback

Brug samme session. Ved ny session sættes stierne til de samme værdier fra
backupblokken. Rul helst tilbage, når skabet er lukket og der ikke er en
aktiv session. Behold eksisterende SQLite og kameraets billeder og
resultatfiler. Nye journaler og lån kan være gemt siden backup.

```bash
printf 'CABINET_CONTROL=0\n' | sudo install -m 640 -o root -g root /dev/stdin "$profile"
sudo systemctl restart "$api"
git -C "$repo" switch --detach "$(cat "$backup/previous-sha")"
read -r acl_uid acl_gid acl_mode < "$backup/acl-mode"
sudo install -m "$acl_mode" -o "$acl_uid" -g "$acl_gid" "$backup/mosquitto.acl" "$acl"
sudo mv "$drop" "$backup/disabled-cabinet-control.conf"
sudo mv "$profile" "$backup/disabled-cabinet-control.env"
sudo systemctl daemon-reload
sudo systemctl reload mosquitto.service || sudo systemctl restart mosquitto.service
sudo systemctl restart "$api"
if [[ "$(cat "$backup/camera-pid")" -gt 0 ]]; then sudo systemctl restart "$camera"; fi
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:8000/health
```

## Grænser i den installerede firmware

Bekræft den faktiske `simulated`-værdi. Repositoryets SmartLocker V3
har `Config::Relay::HARDWARE_ENABLED=false` som standard. Hvis den
installerede build også melder `simulated:true`, findes der ingen
backend-kommando, der kan slå den fysiske relæpuls til. En særskilt
hardwareverifikation og eventuel godkendt firmwareopdatering kræves
for fysisk oplåsning i det tilfælde. En defekt NVS-journal, ustabil
lågesensor eller en firmware uden MQTT TLS kan heller ikke repareres
af Azure. Ægte låseposition kræver en separat måling fra den faktiske
rigel eller lås. Gatewayen bruger de eksisterende schema 3-topics og
har ingen anmodning om at slette NVS.


## Gentag softwareprøven

Kør `npm run build` fra `apps/web` og derefter
`bash services/local-api/tools/cabinet-integration.sh` fra repositoryets
rod. Prøven kræver Python-testafhængigheder, Mosquitto og Docker. Den
starter en separat PostgreSQL 17 i hukommelsen, en lokal webserver og en
midlertidig broker med TLS og den aktuelle ACL. Den bruger simulerede
ESP32- og kamerabeskeder over rigtig MQTT. Kaldet fra Pi til webserveren
kører over loopback HTTP. Brug SSH eller en godkendt driftskanal til den
separate fysiske acceptprøve.


### Forsøg med før- og efterbillede

Opdatér først begge Pi-tjenester og ESP32-firmwaren til samme revision. Sæt
`CABINET_BEFORE_CAPTURE=1` i Pi-gatewayens servicekonfiguration og genstart
gatewayen. Indstillingen er slået fra som standard. Uden den ændres
adgangsflowet ikke, og der tages kun det normale efterbillede.

Efter serverens RFID-godkendelse tages førbilledet med lukket låge og
tændt lys, **før** ESP32'en får åbnesignalet. Førbilledet er ikke en AI-afgørelse;
efterbilledet verificerer stadig indholdet efter lukning. Hvis førbilledet
ikke kan gemmes i tide, frigives låsen ikke. Kameraets normalprioritet over
træning, gyldige sessions-id'er og krav om lukket låge bevares.

Førbilleder gemmes privat på Pi'en i `billeder/skab-v3/before/`, navngivet med
sessions-id (højst de seneste 20, maksimalt 2 MiB pr. foto). Efterbilleder ligger
fortsat i `billeder/skab-v3/`; efterbilledets lokale JSON indeholder sessions-id.
Ingen af delene er træningsfotos eller skal med i Git.

Den første billedanmodning og adgangsgodkendelsen kræver fortsat
kamera-status højst 6 sekunder gammel. En gentagelse for et allerede startet
efterbillede får op til 12 sekunder; ESP32'ens samlede billedvindue er
25 sekunder med den nye firmware. Det sænker ikke modeltærsklen og tillader
ikke et udlån uden et valideret efterbillede. Ingen Azure-deploy eller
databasemigration er nødvendig.
