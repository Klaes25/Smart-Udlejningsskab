# Projektkontekst

**22. november 2026 · Weekendssprint efter iteration 2**

## Formål og eksamenskontekst

Smart Udlejningsskab er et tværfagligt eksamensprojekt på 3. semester af IT-teknologuddannelsen på Zealand. Målet er at give studerende mobil adgang til at låne og aflevere skolens udstyr og give personale overblik over beholdning og hændelser. Projektet kombinerer webudvikling, netværk, cloud, databaser, adgangskontrol og indlejrede systemer.

## Implementeret i iteration 2

Den danske Next.js-webapp består af en offentlig forside, et brugerområde med egne udlån og et beskyttet administrationsområde. Dashboardets nøgletal beregnes i PostgreSQL. Siderne viser registrerede brugere, udstyr, udlån, skabe og audithændelser og har tomme tilstande. Udstyr kan oprettes, søges, filtreres, redigeres, skifte status og arkiveres. Hvert udstyrsskift og den tilhørende auditpost gemmes i én transaktion.

Better Auth håndterer login og sessioner. Administratorrollen håndhæves på serversiden. Første administrator oprettes ved en eksplicit driftskommando. Udlån vises i UI, og oprettelse og aflevering af lån afventer en senere arbejdsgang. Hardwarestatus vises som ukendt eller ikke integreret.

Webappen er en modulær monolit med PostgreSQL 17, Drizzle ORM og eksplicitte migrationer. Zod validerer serverinput, og Vitest dækker validering og databaseadfærd. Docker Compose binder webappen til IPv4-loopback og holder databaseporten privat. Webappens databaserolle er adskilt fra ejeren og migrationskommandoen. [Datamodel og drift](DATABASE.md) · [Sikkerhedsgrundlag](SECURITY.md)

Iteration 1 byggede de første sider med demonstrationsdata. Den efterfølgende [sikkerhedsaudit](SECURITY_AUDIT_2026-11-19.md) indførte loopback-binding, sikkerhedsheaders og containerbegrænsninger. Iteration 2 har erstattet demodata med en tom database ved ny installation.

## Weekendssprint · Brugeradministration

Administratoren opretter lånerkonti på `/admin/brugere`, søger på navn og e-mail og åbner en konto for at redigere profil eller ændre status. Dashboardet bruger Better Auths eksisterende e-mail-login. Administratoren genererer adgangskoden i en adgangskodeadministrator og udleverer den fortroligt. Deaktivering kræver bekræftelse, forhindrer nyt login og afslutter eksisterende sessioner. Brugeroprettelse, profilændringer og statusskift logges i samme transaktion som dataændringen. [Sikkerhed](SECURITY.md)

Migration `0002_user_administration` giver eksisterende konti aktivstatus som standard og bevarer deres UUID og relationer. RFID/NFC afventer en senere iteration. En fremtidig briktilknytning kan referere til UUID fra en separat tabel. [Datamodel og migration](DATABASE.md)

## Planlagt arkitektur

| Komponent | Planlagt ansvar |
| --- | --- |
| Microsoft Azure | Webapp/PWA, dashboard, API, identitet og central database |
| Raspberry Pi | Python/FastAPI, lokal SQLite, Mosquitto MQTT og sensorer |
| ESP32 | Elektronisk lås, sensorer og MQTT-kommunikation |
| Linux-skoleserver | Docker-baseret udviklingsmiljø |
| GitHub | Versionsstyring og samarbejde |

En fremtidig anmodning går fra mobilwebapp til Azure API, videre via en sikker forbindelse til Raspberry Pi og via MQTT til ESP32. API'et skal verificere identitet, rettigheder og udlån. En fysisk sensorbekræftelse skal transporteres tilbage som en særskilt hændelse. Azure, Pi, MQTT, firmware og fysisk oplåsning ligger uden for iteration 2.

## Sikkerhed efter weekendssprintet

Webappen bruger nu nonce-baseret CSP og dynamisk HTML, også på forsiden. Udstyrsmutationer kontrollerer den aktive administrator i transaktionen. [Audit, resultater og driftsgrænser](SECURITY_AUDIT_2026-11-22.md)

## Adgangskodelængde · 23. november 2026

Ved oprettelse af den første administrator eller en låner accepterer udviklingsmiljøet nu adgangskoder på 3–128 tegn. Korte adgangskoder øger risikoen for kontoovertagelse. [Sikkerhedsgrundlag](SECURITY.md)

Vitest bestod alle 32 tests med en isoleret PostgreSQL 17-database, herunder administratorlogin med tre tegn og validering af begge kontotyper ved 2, 3, 128 og 129 tegn. Uden testdatabase bestod 20 tests, og 12 databaseprøver blev sprunget over. Typecheck, ESLint, produktionsbuild, build af driftskommandoen og `docker compose config --quiet` bestod. På den kørende webapp blev administratorlogin, adgang til dashboardet og minimumslængden i lånerformularen verificeret.

## Weekendssprintets kontrolresultater

Kontroller udført 22. november 2026 på Linux med Node.js 22.23.5 og npm 10.9.9. Databasetests brugte PostgreSQL 17.12 i en ny lokal container med midlertidigt datalager, tilfældige testcredentials og en dynamisk IPv4-loopback-port. Runtime- og ejerforbindelser var adskilt. Opgraderingsprøven brugte en anden isoleret container.

| Kontrol | Faktisk resultat |
| --- | --- |
| `npm test` med `TEST_OWNER_URL` og `TEST_APP_URL` | **20 bestået**. Dækker eksisterende adminlogin, udstyr og udlån samt oprettelse, søgning, ændring, dubletter, roller, origin, sidste aktive administrator, deaktiveret login, sessionsstop, aktivering og auditrollback. |
| `npm test` uden databasevariabler | **11 bestået, 9 sprunget over**. |
| `npm run typecheck` og `npm run lint` | **Bestået**. |
| `npm run build -- --webpack` | **Bestået** i en midlertidig arbejdskopi uden lokale miljøfiler. Begge brugerruter byggede som dynamiske ruter. Et tidligere Webpack-forsøg nåede kompilering og typecheck, men ramte tidsgrænsen under sidegenerering. |
| `npm run build` med standardbundleren Turbopack | **Afbrudt** uden afsluttet build. Kompileringen stod stille på en vært med næsten fuld disk og høj I/O-ventetid. |
| `npm run build:ops` | **Bestået**. |
| `npm run db:migrate` og gentagelse | **Bestået** på tom, isoleret database. |
| Opgraderingsprøve med `npm run db:migrate` | **Bestået** fra migration 0001 med testdata. Eksisterende administrator beholdt UUID, aktivstatus efter opgraderingen, credentials, sessionsrække og udlånsreference. Nyt administratorlogin lykkedes. |
| `drizzle-kit check` | **Bestået** for migrationsmetadata. |
| `docker compose config --quiet` | **Bestået** med pladsholdere for nødvendige miljøvariabler. |

Automatiserede tests af brugerhandlingernes HTTP-grænse bruger mocks for Next.js-headers og sessionsopslag. PostgreSQL-tests bruger rigtig Better Auth og de faktiske DB-grants. Visuel browsertest er åben, og kontrollerne omfatter ingen ændringer af driftsdatabase eller deployment.

## Historiske kontrolresultater for iteration 2

Kontrollerne køres på Linux med Node.js 22.23.5, npm 10.9.9, Docker Compose 5.1.3 og PostgreSQL 17.12.

| Kontrol | Resultat |
| --- | --- |
| Drizzle Kit | Genererede skema og kontrollerede, at de versionsstyrede snapshots matcher det aktuelle skema. |
| Migration | Begge migrationer anvendt på et frisk, isoleret volumen. Gentagelse med det bundtede script lykkedes. |
| Vitest med PostgreSQL | 10 af 10 bestod. Dækker tom database, validering, forbindelsesfejl, autentificering, rollegrænser, CRUD, rollback af audit, lånereferencer og nøgletal. |
| Typecheck, ESLint og standardtestkørsel | Bestået. Standardkørslen uden testdatabase kørte 5 tests og sprang de 5 databaseintegrationer over. |
| `npm audit` og `npm audit --omit=dev` | Begge rapporterede nul kendte sårbarheder efter override af en forældet esbuild-version under Drizzle Kit. npm rapporterer fortsat udfasning af ESLint 9 og Drizzle Kits ældre loaderpakker. |
| Compose-konfiguration | Bestået. Standardkonfigurationen publicerer kun web på loopback og venter på databasens healthcheck. |
| Produktionsbuild | Bestået. Offentlig forside genereres statisk. Login, brugerområde og administrative ruter renderes pr. request. |
| Lokal HTTP-integration | Bestået. Login, logout, rollebeskyttede ruter, private cacheheaders, afvist selvregistrering og CSRF, oprettelse, søgning, redigering, arkivering og auditlog blev verificeret med rigtige formularrequests. |
| Docker-build og driftskommando | Bestået. Image bygget fra npm-låsefilen. `docker compose run --rm ops migrate` kunne genkøres mod den migrerede PostgreSQL-instans. |
| Compose-runtime og persistens | Bestået. Web kørte som `node` med skrivebeskyttet rodfilsystem, fjernede capabilities og loopback-binding. PostgreSQL var healthy uden publiceret port. HTTP-kontrollen verificerede login, formularer, CSS, logout og tilbagekaldelse af den gamle session. Efter genstart af webcontaineren kunne det arkiverede udstyr læses fra samme database. |

Databaseprøverne brugte et nyt, isoleret Compose-volumen. Visuel test i en browser, restore-prøve og kontrol af OS-pakker i containerimages er stadig åbne.

## Åbne beslutninger og næste milepæle

- Aftal kontogendannelse, administrator-MFA, datalagring og godkendt backup-/restore-proces, før persondata lægges ind i et delt miljø.
- Implementér autoriseret, transaktionel udlåns- og returneringslogik. Lås udstyrsrækken, før et lån oprettes, og aftal tilladte statusovergange.
- Afklar HTTPS-ingress, databaseversioner, image-scanning, pålidelig rate limiting og enhedsidentiteter før drift. Ingen offentlig endpoint er blevet publiceret i denne iteration.
- Fastlæg datamaster og synkronisering mellem central database og lokal SQLite. Afprøv enhedstelemetri og fysisk sikker adfærd ved strøm- og netværkstab, før låsestyring tilføjes.
