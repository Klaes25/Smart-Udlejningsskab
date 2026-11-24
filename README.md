# Smart Udlejningsskab

Dansk webapp til udstyr og udlån på Zealand. Projektet er et tværfagligt eksamensprojekt på 3. semester af IT-teknologuddannelsen.

Iteration 2 bruger PostgreSQL 17 til beholdning, konti, udlån, skabe og hændelser. Administration kræver login og administratorrolle. Udstyr kan oprettes, redigeres, søges, filtreres og arkiveres. Udlån og skabe er læsevisninger. Administratorer kan oprette, søge, redigere, aktivere og deaktivere brugerkonti. Låsetilstand er ukendt, og hardwarekommunikation afventer en senere iteration.

## Gruppens arbejdsområder

Webappen kører lokalt med PostgreSQL. I den planlagte integration sender ESP32 en sensorobservation via MQTT til Mosquitto på Raspberry Pi. Pi-tjenesten videresender observationen til den centrale API, så dashboardet kan vise den. Gruppens første foreslåede prøve følger én måling hele vejen til skærmen. [Arbejdsdeling og fælles prøve](docs/PROJECT_CONTEXT.md#samarbejde-om-web-raspberry-pi-og-esp32) · [Raspberry Pi og MQTT](services/local-api/README.md) · [ESP32 og sensorer](firmware/esp32/README.md)

## Start med Docker

Kør fra repositoryets rod på en Linux-vært med Docker Compose. Brug tre forskellige, tilfældige hemmeligheder fra `openssl rand -hex 32` i de tomme felter i den lokale fil.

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

Åbn [127.0.0.1:3000](http://127.0.0.1:3000). På skoleserveren kan godkendte udviklere bruge `ssh -N -L 3000:127.0.0.1:3000 bruger@skoleserver`. Behold `BETTER_AUTH_URL=http://127.0.0.1:3000` for denne opstart og brug den samme adresse i browseren. Stop med `docker compose down`. Datavolumen bevares ved almindeligt stop og genstart.

## Første administrator

Kør følgende i Bash fra repositoryets rod, efter at databasen er migreret. Vælg en unik adgangskode på mindst 3 tegn. Kommandoen opretter den første administrator og afviser gentagelse, hvis der allerede findes en. Vælg kontoens korrekte e-mail og navn.

```bash
read -rsp 'Adgangskode til administrator: ' skab_admin_password
printf '\n'
printf '%s' "$skab_admin_password" | docker compose run --rm -T ops create-admin 'din-mail@eksempel.dk' 'Dit navn'
unset skab_admin_password
```

Adgangskoden sendes via standard input og hashes med Better Auth. Appen har lukket selvregistrering. Log ind på `/login`. Administratoroversigten ligger på `/admin`.

## Brugeradministration

Åbn `/admin/brugere` som administrator. Opret en låner med navn, e-mail og en unik adgangskode på mindst 3 tegn, genereret i en adgangskodeadministrator. Udlever adgangskoden direkte til låneren via en godkendt, fortrolig kanal. Låneren logger ind på `/login`. Dashboardet har ingen invitation pr. mail eller selvbetjent ændring af adgangskode.

Søg på navn eller e-mail, og vælg et navn for at redigere oplysninger eller ændre kontostatus. Deaktivering kræver bekræftelse og afslutter kontoens sessioner. En reaktiveret bruger skal logge ind igen. Konti, udlån og historik bevares. Se [databasevejledningen](docs/DATABASE.md) for migration og adgangsmodel.

## Lokal udvikling

Brug Node.js 22 og npm i `apps/web`. En lokal Next.js-proces kræver `DATABASE_URL` til en separat PostgreSQL 17-udviklingsdatabase, `BETTER_AUTH_SECRET` og `BETTER_AUTH_URL`. Angiv dem i en lokal `.env.local` under `apps/web` eller som miljøvariabler. Standard-Compose holder PostgreSQL privat i Docker-nettet. Brug Compose til at udvikle mod den database, eller brug en særskilt database med adgang fra den lokale proces.

```bash
cd apps/web
npm ci
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
npm audit
```

`npm test` kører enhedstests. Databasetests kræver eksplicitte forbindelser til en isoleret tom testdatabase. Se [databasevejledningen](docs/DATABASE.md) for migrationer, tests, backup og gendannelse.

## Struktur

| Sti | Indhold |
| --- | --- |
| `apps/web/app` og `apps/web/components` | Next.js-ruter og genbrugelige visninger |
| `apps/web/db`, `apps/web/drizzle` og `apps/web/lib` | Datamodel, migrationer og serverlogik |
| `infra/postgres` og `compose.yaml` | PostgreSQL-rolle og lokal containerdrift |
| `services/local-api` og `firmware/esp32` | Planlagt Pi-tjeneste og ESP32-firmware |
| `docs` | [Projektkontekst](docs/PROJECT_CONTEXT.md), [beslutninger](docs/DECISIONS.md) og [sikkerhed](docs/SECURITY.md) |

Sikkerhedskontrollerne kan gentages i et lukket Docker-netværksnavnerum med midlertidige data. Kommandoer, resultater og udestående driftskontroller står i [sikkerhedsauditen](docs/SECURITY_AUDIT_2026-11-22.md).
