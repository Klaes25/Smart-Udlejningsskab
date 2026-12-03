# PostgreSQL og datamodel

## Tabeller

| Tabel | Indhold og integritet |
| --- | --- |
| `users` | UUID, navn, normaliseret unik e-mail, rolle, aktivstatus, oprettelsesdato og Better Auths kontofelter. |
| `equipment` | UUID, navn, beskrivelse, kategori, valgfrit unikt serienummer, registreret status og tidsstempler. Navn, kategori og udfyldt serienummer kan ikke være blanke. |
| `loans` | UUID og to foreign keys til bruger og udstyr. Et partielt unikt indeks tillader højst ét aktivt udlån pr. genstand. Check constraints binder status til faktisk aflevering og sikrer kronologien. |
| `events` | UUID, type, beskrivelse, tidspunkt, mål-ID og valgfri brugerrelation. Mål-ID kan referere til forskellige objekttyper. Runtime-rollen kan tilføje og læse hændelser. |
| `cabinets` | UUID, navn, beskrivelse, registreret status og seneste observation. `slug` er skabsnavnet i MQTT-topics (fx `skab1`), og `ingest_token_hash` er SHA-256 af Pi'ens token. Låsetilstand og forbindelsesstatus vises endnu som ukendt og ikke integreret. |
| `cabinet_observations` | Observationer fra Pi'en. Primærnøglen er Pi'ens `haendelse_uuid`, så gensendelser ikke giver dubletter. Skab, emne, JSON-data, måletid (`observed_at`) og modtagelsestid. Runtime-rollen kan kun indsætte og læse. |
| `auth_accounts`, `auth_sessions`, `auth_verifications` | Better Auths credentials, sessioner og verifikationstabellen til auth-skemaet. Konto og session refererer til brugeren. |

Udstyrets viste udlånsstatus udledes af et aktivt udlån. Beholdning og tilgængelighed medregner ikke arkiverede genstande. Arkivering er en statusændring, så referencer og historik bevares. Udstyr med aktive udlån låses for redigering og arkivering. Udstyrsmutationer låser rækken ved opdatering og gemmer hændelse og ændring i én transaktion. Fremtidig oprettelse af lån skal låse samme udstyrsrække og kontrollere registreret status i samme transaktion.

Skabets registrerede driftsstatus kommer fra den centrale database. `last_observed_at` opdateres, når Pi'en sender observationer, og flyttes kun frem. Pi'ens token knytter observationerne til `cabinets.id`. Udstedelse og spærring af tokens sker med `ops cabinet-token` og `ops cabinet-revoke` over ejerforbindelsen. [Modtager og svarformat](../services/local-api/README.md#modtager-i-webappen) Adgang til PostgreSQL ligger hos den centrale backend. [Integration med Pi og ESP32](PROJECT_CONTEXT.md#første-fælles-prøve)

## Roller og migrationer

PostgreSQL 17-tjenesten har ingen publiceret port i standard-Compose. Det persistente volumen initialiserer `skab_owner` og den afgrænsede rolle `skab_app`. Kun den eksplicitte `ops`-kommando bruger ejeren. Webprocessen har læserettigheder, indsættelsesrettigheder på udstyr og hændelser, opdateringsrettigheder til udvalgte udstyrsfelter samt rettigheder til sessionsoprettelse og -sletning. Migration `0002_user_administration` giver desuden runtime-rollen kolonneafgrænset oprettelse af brugere og credential-rækker samt opdatering af navn, e-mail, verifikationsflag, aktivstatus og ændringstidspunkt. Database-defaulten giver nye brugere rollen `borrower`, og en rækkeadgangspolitik på `auth_accounts` afgrænser indsættelser til låneres egne e-mail/adgangskode-credentials. Migration `0003_pi_observations` giver runtime-rollen læsning og indsættelse i `cabinet_observations` og opdatering af `cabinets.last_observed_at`. Rollen kan ikke skrive rollefeltet, ændre eksisterende passwordhashes, ændre skabsnavne eller Pi-tokens, ændre eller slette observationer, migrere eller slette auditdata.

Opdatér skemaet og kør `npm run db:generate -- --name kort_navn` fra `apps/web`. Gennemgå SQL og snapshots. Kør `docker compose run --rm ops migrate` på et migreringsimage bygget fra samme revision. Kør én migrering ad gangen. Drizzle gemmer migrationsjournalen i databasen. Startsekvens og første administrator står i [README](../README.md). `npm run db:migrate` kan bruges lokalt med ejerforbindelsen angivet som `DATABASE_URL`. Nye databaser har tomme tabeller efter migration.

Skift af adgangskoder til eksisterende databasevolumener kræver en særskilt PostgreSQL-rotation. Ændring af `.env` ændrer kun, hvordan containerne konfigureres ved opstart og initialisering. Brug URL-sikre, tilfældige hex-værdier som angivet i `.env.example`.

## Kontoændringer og RFID/NFC

`0002_user_administration` er fremadrettet. Eksisterende konti arver `active = true`, mens UUID'er, credentials, sessioner og fremmednøgler bevares. Nye audittyper dækker oprettelse, redigering, aktivering og deaktivering. Kontomutationer og audit gemmes samlet. Deaktivering sletter også sessioner i transaktionen. Et triggercheck på sessionsindsættelse tager en delt lås på brugerrækken for at koordinere med en samtidig statusændring. Administrator-bootstrap og brugeradministration bruger samme transaktionslås omkring kontoskift og kontrol af sidste aktive administrator.

Briktilknytning refererer til `users.id`. Navn og e-mail kan ændres uden at ændre brugerens UUID eller påvirke tilknytningen. Deaktivering lukker også kontoens afventende registreringer i samme transaktion. Fysisk adgang kræver en separat autorisationskontrol af både tilknytning, konto og adgangspolitik.

Før en opgraderet app startes i et eksisterende miljø, skal en ejer autorisere opgraderingen, sikre en backup og køre migrationen med den separate `ops`-forbindelse fra samme version som webappen. Undgå gammel webkode under skiftet, så aktive sessioner og kontostatus håndhæves af samme version.

## Backup og gendannelse

Behandl dumps som hemmelige data, fordi de indeholder persondata, passwordhashes og sessioner. Opbevar dem beskyttet og adskilt fra Git.

```bash
umask 077
docker compose exec -T db pg_dump --username=skab_owner --dbname=skab --format=custom > skab.backup
test -s skab.backup
```

Gendan først til et særskilt Compose-projektnavn og et nyt volumen. Eksemplet kræver en separat, beskyttet `.env.restore` med nye, tilfældige værdier. Kontrollér altid, at det valgte projektnavn og volumen er nye. Stop webadgang til gendannelsestesten.

```bash
docker compose --env-file .env.restore -p skab-restore up -d --wait db
docker compose --env-file .env.restore -p skab-restore exec -T db pg_restore \
  --username=skab_owner --dbname=skab --no-owner --exit-on-error --single-transaction < skab.backup
```

Bevar rettigheder i både dump og gendannelse. Den friske Compose-instans opretter rollen `skab_app` før gendannelsen, og arkivet indeholder også kolonnerettighederne fra migration 0002. Kontrollér migreringsniveau, tabelrækker og rollegrants i gendannelsen. Gennemgå sessionstilbagekaldelse og et eventuelt skift til det gendannede miljø særskilt. Kør en gendannelsesprøve, før processen bruges på vigtige data.

## Isolerede databasetests

Kør en særskilt Compose-instans eller PostgreSQL 17-testserver med migrationshistorik og tomme domænetabeller. Ved lokal Vitest kan en midlertidig Compose-overstyring publicere databaseporten på IPv4-loopback i den isolerede instans. Eksportér `TEST_OWNER_URL` og `TEST_APP_URL` til den instans og kør `npm test` fra `apps/web`. Testen afviser en database med eksisterende bruger-, beholdnings- eller hændelsesdata og skriver egne testposter. Brug altid et særskilt testvolumen.

## RFID-registreringsstation

Migration `0004_rfid_station` følger `0003_pi_observations`. Den tilføjer
stationer med SHA-256-tokenhash, registreringssessioner, briktilknytninger,
uforanderlige scan-kvitteringer og et fingeraftryk af serverens UID-nøgle.
Sessioner refererer til den valgte låners UUID og administratorens UUID.
Delvise unikke indekser begrænser afventende sessioner til én pr. station
og pr. låner. Databaseconstraints begrænser vinduet til 60 sekunder.
Udløb håndhæves ved opslag, og udløbet status gemmes ved relevante efterfølgende
mutationer. En scanning kan afslutte sessionen højst én gang.

Brikkens kanoniske UID repræsenteres af et globalt unikt HMAC-digest.
Den oprindelige låner og digest kan ikke ændres. Karantæne og tilbagekaldelse
bevarer posten. En session kan have flere afviste scans, men kun én
link-kvittering. Scan-ID'et er globalt unikt. Scanresultat og auditpost
committes med en eventuel brik og statusændring.

Ejeren udsteder, roterer og spærrer stationstokens. Runtime kan læse
nødvendige felter, indsætte brik, session, nøglefingeraftryk og kvittering
med kolonnegrants samt opdatere sessionens og brikkens status. Den kan
hverken ændre tokens eller slette RFID-poster. En trigger afviser ændring
eller sletning af scan-kvitteringer. Den additivt ændrede audit-enum
indeholder `rfid_enrollment`, `rfid_card_state` og `rfid_station_token`.
[RFID API og drift](RFID_API.md)
