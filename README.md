# Smart-Udlejningsskab
Intelligent udlejningsskab med appbaseret adgangskontrol, ESP32, Raspberry Pi, MQTT, lokal database og Azure-integration. Udviklet som tværfagligt eksamensprojekt inden for netværksteknologi og indlejrede systemer.

Læs [projektkonteksten](docs/PROJECT_CONTEXT.md) for status og arbejdsdeling og [beslutningsloggen](docs/DECISIONS.md) for arkitekturvalg.

## Delsystemer

| Mappe | Indhold |
|---|---|
| [`apps/web/`](apps/web/) | Webapp og dashboard (Next.js, PostgreSQL 17, Drizzle, Better Auth). Modtager hændelser fra Pi'en på `POST /api/pi/haendelser` |
| [`apps/android/`](apps/android/README.md) | Android-app (TWA), der åbner webappen. Bygges med Bubblewrap, når webappen har en offentlig HTTPS-adresse |
| [`services/local-api/`](services/local-api/README.md) | Pi-tjeneste: abonnerer på MQTT, gemmer i SQLite, viser et læsende API og sender hændelser videre til webappen |
| [`services/arduino-sim/`](services/arduino-sim/README.md) | Simulerer skabets ESP32 på MQTT, så Pi-tjenesterne kan testes uden hardware |
| [`raspberry_pi/`](raspberry_pi/README.md) | Billedgenkendelse ved aflevering (kamera, ML-model, lokal lagring, MQTT) |
| [`firmware/esp32/`](firmware/esp32/README.md) | ESP32-firmware og krav til den |
| [`firmware/esp32/SmartLocker_V3/`](firmware/esp32/SmartLocker_V3/) | Skabets firmware: lås, dørsensor, klimasensor, RFID-læser og MQTT |
| [`firmware/esp32/RFID_Station_V3/`](firmware/esp32/RFID_Station_V3/README.md) | ESP32 med RC522, der registrerer nøglebrikker direkte mod backend over HTTPS |
| [`infra/`](infra/README.md) | PostgreSQL-rolle til Compose og [opsætning af Raspberry Pi](infra/raspberry-pi/README.md) (Mosquitto, systemd) |
| [`docs/`](docs/) | [MQTT-aftale](docs/MQTT.md), [database](docs/DATABASE.md), [sikkerhed](docs/SECURITY.md) og [trusselsmodel](docs/THREAT_MODEL.md) |

## Start webappen med Docker

Kør fra repositoryets rod på en Linux-vært med Docker Compose. Udfyld `.env` med forskellige, tilfældige værdier fra `openssl rand -hex 32`.

```bash
cp .env.example .env
chmod 600 .env
# Udfyld .env i en editor.
docker compose config --quiet
docker compose up -d --wait db
docker compose build web
docker compose run --rm ops migrate
docker compose up -d web
```

Åbn [127.0.0.1:3000](http://127.0.0.1:3000). Stop med `docker compose down`. Datavolumenet bevares ved stop og genstart.

### Første administrator

Kør efter migrationen. Kommandoen afviser gentagelse, hvis der allerede findes en administrator.

```bash
read -rsp 'Adgangskode til administrator: ' skab_admin_password
printf '\n'
printf '%s' "$skab_admin_password" | docker compose run --rm -T ops create-admin 'din-mail@eksempel.dk' 'Dit navn'
unset skab_admin_password
```

Log ind på `/login`. Administrationen ligger på `/admin`. Selvregistrering er slået fra.

## Lokal udvikling af webappen

Brug Node.js 22. En lokal Next.js-proces kræver `DATABASE_URL`, `BETTER_AUTH_SECRET` og `BETTER_AUTH_URL`, fx i `apps/web/.env.local`.

```bash
cd apps/web
npm ci
npm run dev
npm run typecheck && npm run lint && npm test
```

Databasetests kræver en isoleret, tom testdatabase. Se [databasevejledningen](docs/DATABASE.md) for migrationer, tests, backup og gendannelse.

### Playwright-test af brugerforløb

`npm run test:e2e` afprøver webappen i en browser: login uden adgang, forkert adgangskode, administratorens oprettelse af udstyr og låner, og at en låner ikke kan åbne administrationen. Scriptet `scripts/e2e.sh` starter en tom PostgreSQL 17 i en midlertidig container på `127.0.0.1`, kører migrationerne, opretter en testadministrator med tilfældig adgangskode, bygger webappen og starter den på port 3100 med runtime-rollen. Containeren slettes bagefter.

```bash
cd apps/web
npx playwright install --only-shell chromium   # første gang
npm run test:e2e
npx playwright show-report                     # rapport ved fejl
```

Kræver Docker og imaget `postgres:17-bookworm`. Testene kan ikke køres mod en database med driftsdata: konfigurationen afviser at starte uden scriptet.

Se [Komplet SmartLocker V3-integration og opdatering til Rinus](docs/CABINET_INTEGRATION.md) for adgang, MQTT, kamera og afstemning.

## RFID-registreringsstation

I prototypemiljøet giver `RFID_TEST_MODE=true` administratorer adgang til
**Genaktivér** og **Genregistrér** under **Brugere → Administrér nøglebrik**.
Flaget er som standard `false`. [Arbejdsgang og drift](docs/RFID_API.md#testtilstand-i-dashboardet)

Personale kan oprette en låner, vælge en RFID-station og knytte en brik til
kontoen i dashboardet. ESP32-stationen henter jobbet og sender brikkens UID til
webappen over HTTPS. Følg [klargøring og API-kontrakt](docs/RFID_API.md) for
databaseopgradering, stationsnøgle og afprøvning.

Skabsovervågning, fysisk test og migrationsrækkefølge er beskrevet i den tekniske rapport. [Skabsovervågning](docs/CABINET_MONITORING.md)

Forberedt udrulning af skabsovervågning og RFID følger de særskilte runbooks. [Azure-staging](docs/AZURE_STAGED_ROLLOUT.md) · [Pi-opdatering til Rinus](docs/Pi_UPDATE_RINUS.md)

## AI-træning fra skabets kamera

Se [indsamling, sikker eksport og træning på laptop](docs/AI_TRAINING.md). Funktionen er slået fra som standard.
