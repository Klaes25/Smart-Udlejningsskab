# Projektkontekst

**24. november 2026 · Webstatus og plan for samarbejdet om skabet**

## Formål og eksamenskontekst

Smart Udlejningsskab er et tværfagligt eksamensprojekt på 3. semester af IT-teknologuddannelsen på Zealand. Målet er at give studerende mobil adgang til at låne og aflevere skolens udstyr og give personale overblik over beholdning og hændelser. Projektet kombinerer webudvikling, netværk, cloud, databaser, adgangskontrol og indlejrede systemer.

## Implementeret i iteration 2

Den danske Next.js-webapp består af en offentlig forside, et brugerområde med egne udlån og et beskyttet administrationsområde. Dashboardets nøgletal beregnes i PostgreSQL. Siderne viser registrerede brugere, udstyr, udlån, skabe og audithændelser og har tomme tilstande. Udstyr kan oprettes, søges, filtreres, redigeres, skifte status og arkiveres. Hvert udstyrsskift og den tilhørende auditpost gemmes i én transaktion.

Better Auth håndterer login og sessioner. Administratorrollen håndhæves på serversiden. Første administrator oprettes ved en eksplicit driftskommando. Udlån vises i UI, og oprettelse og aflevering af lån afventer en senere arbejdsgang. Dashboardet viser skabets seneste rapporterede låge-, lås- og forbindelsesstatus.

Webappen er en modulær monolit med PostgreSQL 17, Drizzle ORM og eksplicitte migrationer. Zod validerer serverinput, og Vitest dækker validering og databaseadfærd. Docker Compose binder webappen til IPv4-loopback og holder databaseporten privat. Webappens databaserolle er adskilt fra ejeren og migrationskommandoen. [Datamodel og drift](DATABASE.md) · [Sikkerhedsgrundlag](SECURITY.md)

Iteration 1 byggede de første sider med demonstrationsdata. Den efterfølgende [sikkerhedsaudit](SECURITY_AUDIT_2026-11-19.md) indførte loopback-binding, sikkerhedsheaders og containerbegrænsninger. Iteration 2 har erstattet demodata med en tom database ved ny installation.

## Weekendssprint · Brugeradministration

Administratoren opretter lånerkonti på `/admin/brugere`, søger på navn og e-mail og åbner en konto for at redigere profil eller ændre status. Dashboardet bruger Better Auths eksisterende e-mail-login. Administratoren genererer adgangskoden i en adgangskodeadministrator og udleverer den fortroligt. Deaktivering kræver bekræftelse, forhindrer nyt login og afslutter eksisterende sessioner. Brugeroprettelse, profilændringer og statusskift logges i samme transaktion som dataændringen. [Sikkerhed](SECURITY.md)

Migration `0002_user_administration` giver eksisterende konti aktivstatus som standard og bevarer deres UUID og relationer. Administrationsområdet kan starte en brikregistrering på den separate ESP32-station. Jobs, brikstatus og kvitteringer gemmes i PostgreSQL, og stationen bruger sin egen tjenesteidentitet. [Datamodel og migration](DATABASE.md)

## Samarbejde om web, Raspberry Pi og ESP32

På Linux-skoleserveren omfatter Compose webappen, PostgreSQL og driftskommandoen `ops`. Dashboardet læser skabsregistreringer og den seneste observation af `laage/status`, `laas/status` og `arduino/forbindelse` fra PostgreSQL. Låge og lås vises kun som kendte, mens ESP32'en er online; ellers vises de som “Ukendt” med seneste måling. Visningen er testet med syntetiske hændelser gennem Pi-modtageren, ikke med rigtig hardware. Pi- og firmwaremapperne indeholder hver en README. Gruppens eventuelle forsøg på egne enheder skal verificeres sammen, før de kan beskrives som en integration i dette repository.

| Arbejdsområde | Hvad området leverer ved næste integration | Hvad de andre skal kunne bruge |
| --- | --- | --- |
| Web og central API, planlagt i Azure | API'et modtager og validerer observationer fra Pi. Webappen viser skab, observationstid og status. Ved senere udlån kontrollerer backend bruger, rettighed og lån. | Den Pi-ansvarlige får et eksempel på en accepteret observation, et afvist input og det svar, der kvitterer for modtagelse. |
| Raspberry Pi og MQTT | Mosquitto formidler beskeder på enhedsnettet. Den planlagte FastAPI-tjeneste behandler observationer, bruger lokal SQLite og sender dem videre til central API. | Den firmwareansvarlige får topic, beskedformat og klientrettigheder. Den webansvarlige får en observation med samme identitet og måletid efter videresendelse. |
| ESP32 og skab | Firmware aflæser de tilsluttede sensorer og publicerer observationer via MQTT. Ved senere låsestyring validerer ESP32 kommandoer og rapporterer udfald. | Den Pi-ansvarlige får et eksempel på en faktisk måling, hvad sensoren fysisk måler, og hvordan firmware angiver en manglende måling. |

### Første fælles prøve

Forslaget er at følge én sensorobservation fra et testskab gennem ESP32 → Mosquitto på Pi → Pi-tjeneste → central API → dashboard. Prøven kan gennemføres uden at aktivere låsen. En dørkontakt kan eksempelvis bekræfte, at døren er lukket. En visning af riglens position kræver en observation af selve riglen.

1. **Aftal beskeden.** Vælg én sensor. Skriv et eksempel med skabs-/enheds-ID, entydigt hændelses-ID, måletid med tidszone, måletype og værdi. Aftal også skemaversion, tidskilde, grænsen for en forældet måling og sammenhængen mellem enheds-ID og skabets UUID.
2. **Prøv begge forbindelser.** De ansvarlige for ESP32 og Pi aftaler topic, retning, QoS, retained-politik og klientrettigheder. De ansvarlige for Pi og web aftaler transport, tjenesteidentiteter, kvittering og gensendelse. Brug samme eksempel på begge grænser. Fastlæg, hvilke observationer SQLite skal bevare under udfald.
3. **Følg observationen.** Sammenhold én fysisk måling med beskeden på Pi og værdien i dashboardet via hændelses-ID. Afbryd forbindelsen i testmiljøet, og kontrollér, at visningen bliver forældet efter den aftalte frist. Gensend samme observation og derefter en ældre observation. Forvent én registrering af den gentagne hændelse og bevarelse af den nyeste måling. Et skab uden målinger skal vise ukendt tilstand.
4. **Registrér resultatet.** Angiv dato, firmware- og softwareversioner, testskab, observeret resultat og hvilke led der brugte en simulator. En prøve med en syntetisk besked kan verificere modtageren. En fysisk ende-til-ende-prøve kræver også sensor og ESP32.

Følgende syntetiske observation af en dørkontakt er et forslag til gruppens første testbesked. Feltnavne, sensor og værdier er åbne for aftale. Brug kun eksemplet i et isoleret testmiljø.

```json
{
  "schemaVersion": 1,
  "eventId": "test-event-001",
  "deviceId": "test-esp32-01",
  "observedAt": "2026-11-24T10:00:00Z",
  "measurement": "door_contact",
  "value": "closed"
}
```

Med en aftalt kobling mellem `test-esp32-01` og et testskab skal modtageren kunne placere målingen på det skab. Ved et ukendt enheds-ID skal modtageren afvise observationen og bevare den senest kendte tilstand.

Fysisk oplåsning er en senere milepæl. Den planlagte vej går fra browser via autoriseret central API til Pi og videre via MQTT til ESP32. Knyt anmodning, eventuel afvisning, kommandosvar og efterfølgende sensorobservation til samme korrelations-ID. En MQTT-kvittering viser alene noget om beskedlevering. Se komponenternes arbejdsnoter og kriterierne for fysisk afprøvning. [Raspberry Pi](../services/local-api/README.md) · [ESP32](../firmware/esp32/README.md) · [Sikkerhedsgrundlag](SECURITY.md)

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

## Dokumentationskontrol · 24. november 2026

Lokale dokumentlinks og overskriftsankre blev kontrolleret. Compose-konfigurationen med profilen `ops` bestod valideringen og angav tjenesterne `db`, `web` og `ops`. Vitest bestod 20 tests. De 12 databaseintegrationstests blev sprunget over, fordi testforbindelserne var udeladt.

En særskilt dump-/restore-prøve kørte i en isoleret PostgreSQL 17-container med migrationernes SQL og en syntetisk skabsregistrering. Prøven bekræftede registreringen, læseadgang og udvalgte rettigheder fra 0002 efter gendannelse, herunder at webrollen fortsat var afskåret fra at ændre brugerrollen. Driftsbackup og gendannelse af hele miljøet med migrationsjournal afventer en særskilt prøve. MQTT, Pi, ESP32 og fysisk låsestyring er fortsat uverificerede i projektet.

## Raspberry Pi og MQTT · 26. november 2026

Gruppens MQTT-aftale står nu i [MQTT.md](MQTT.md). Mosquitto-opsætningen i [infra/raspberry-pi](../infra/raspberry-pi/README.md) kræver login for alle klienter, giver hver klient egne topics via ACL og bruger TLS på port 8883 for enheder på skabets net. Pi-tjenesterne forbinder via loopback. Ingen konto må endnu publicere låsekommandoer. Pi-tjenesten og kameratjenesten kan startes automatisk med systemd. Pi-tjenesten har en udbakke og en HTTPS-afsender, der sender hændelser til central API med et bearer-token og prøver igen ved udfald. Afsenderen er afprøvet mod en falsk modtager. Endpoint, token og svarformat er et forslag, der afventer aftale med den webansvarlige. En [Arduino-simulator](../services/arduino-sim/README.md) gør det muligt at teste kæden uden hardware.

Kontroller den 26. november på en udviklingsmaskine med Mosquitto 2.1.2 og kun testdata: local-api bestod 42 tests og simulatoren 17. Brokerscriptet kørte i testtilstand. Anonyme klienter og klienter uden TLS blev afvist. Simulatoren forbandt over TLS med eget login, og local-api gemte forløbet med dubletter frasorteret. Projektets Raspberry Pi 3, ESP32 og den rigtige kameratjeneste er ikke afprøvet.

## PWA og Android-app · 1. december 2026

Webappen har et webmanifest og ikoner, så den kan føjes til startskærmen. Der er ingen service worker, og appen virker ikke offline. [`apps/android/`](../apps/android/README.md) indeholder Bubblewrap-konfigurationen til en Android-app (TWA), der åbner webappen. Appen peger på Azure-instansen på port 8443. En signeret APK er bygget og verificeret, men ingen del er afprøvet på en telefon. Bindingen til domænet kræver, at denne gren er deployet, og at `ANDROID_PACKAGE_NAME` og `ANDROID_CERT_SHA256` er sat på serveren.

## RFID-registreringsstation · 2. december 2026

En aktiv administrator kan vælge en aktiv låner, starte en registrering
på personalets station, følge nedtællingen eller annullere. Stationen
henter jobbet og afleverer sit NVS-scan over HTTPS. Dashboardet viser
tilknytning efter databasecommit. Karantæne og permanent tilbagekaldelse
bevarer brikkens tilknytning og historik. Stationsidentitet, Pi-token og
brugerlogin administreres separat. Der er ingen integration til oplåsning.
[API-kontrakt, udrulning og fysisk prøve](RFID_API.md)

Kontrol på Node.js 22.23.5 og isoleret PostgreSQL 17: 76 Vitest-tests
bestod med database, 57 bestod i standardkørslen og 19 blev sprunget over
uden database. `security-check.sh` bestod på en frisk database og ved
opgradering fra 0003 med eksisterende testkonto og udlån. Kontrollen kørte
både eksisterende webprøver og RFID-kald mod et produktionsbuild.
Typecheck, lint, produktionsbuild, ops-build, Drizzle-kontrol og
Docker-build samt Compose-validering bestod.

Chromium verificerede låneroprettelse, stationsvalg, nedtælling,
annullering, automatisk statusopdatering efter commit, karantæne og
tilbagekaldelse. Den uændrede `StationProtocol.cpp` blev kompileret med
ArduinoJson 7.4.3 og accepterede faktiske 200-, 409- og 410-svar fra
testserveren. Stoppet testdatabase gav tomt 503-svar fra begge RFID-ruter.
Prøverne brugte en simuleret station over HTTP på loopback. Fysisk ESP32,
RC522, NVS efter strømafbrydelse og den nye API over Azure-ingress afventer
fælles afprøvning.

## SmartLocker V3 MQTT · 4. december 2026

Pi, central API og dashboard bruger firmwaretelemetri med schema 3. De eksisterende kameratopics, skabstokens og særskilte låsemålinger bevares. [MQTT-aftale](MQTT.md) · [Opdatering af Pi](MQTT-firmware.md)

Med syntetiske ESP32-beskeder bestod prøven af Mosquitto med TLS, afvisning af forkert skab og adgangsgodkendelser, SQLite-udbakken samt gentaget journal-kvittering. Vitest bestod 61 tests mod en isoleret PostgreSQL 17 efter migration og en gentagelse af migrationen. Chromium viste online/offline, lågens tilstand og den særskilte låsemåling efter kald til central API. Der indgik ingen fysisk Pi, ESP32, lås eller kamera.

Den særskilte Azure-testbackend `skab-pi-dev` kører med migration `0004_esp32_observations`. HTTPS-modtageren kvitterede for schema 3 via Pi-tjenestens normale HTTPS-afsender, og de 14 eksisterende observationer var bevaret. Prøven genbrugte eksisterende hændelses-id'er for at teste modtagelse og idempotens uden at tilføje testmålinger til skabets historik. Opdatering af den fysiske Pi og en måling fra selve lågen afventer adgang til skabet.

## Skabsovervågning og klima · 5. december 2026

Administrationspanelet viser DHT22, låge, særskilt låsepositionsmåling samt hver sin forbindelsesstatus for Raspberry Pi og ESP32. Historik bruger de samme observationer, som Pi gemmer under internetudfald. Konfigurerbare klimagrænser og tilstandsskift journalføres centralt. Den fysiske prøve koordineres med Pi- og firmwareansvarlige efter gennemgang af kontrakten. [Teknisk rapport](CABINET_MONITORING.md) · [MQTT-aftale](MQTT.md)

## RFID-testtilstand · 5. december 2026

Under **Brugere → Administrér
nøglebrik** kan administratorer genaktivere eller frigive tilbagekaldte
brikker, når webtjenesten har `RFID_TEST_MODE=true`. Frigivne brikker kan
registreres via stationens sædvanlige arbejdsgang. [RFID API og drift](RFID_API.md#testtilstand-i-dashboardet)

På isoleret PostgreSQL 17 bestod 90 Vitest-tests og sikkerhedsscriptet.
Chromium bestod 10 prøver med testtilstand slået til samt RFID-prøven med den
slået fra. En simuleret station sendte samme brik i en ny registrering efter
frigivelse. De første browserkørsler blev blokeret af værtsmiljøets manglende
biblioteks- og fontkonfiguration og blev gentaget med begge dele på plads.
Typecheck, lint, Drizzle, Compose, Docker-build og opgradering fra 0006 med
bevaret brikhistorik og kvittering bestod.

Azure-prototypen `skab-pi-dev` kører `skab-pi-dev:rfid-test-3c490b42bee9`
med migration 0007 og testtilstand slået til. HTTPS-kontrollen bekræftede
login og adgangsbeskyttelse for briksiden samt RFID-, Pi- og admin-API.
Browserhandlingerne blev prøvet med isolerede testdata og en simuleret
station. Udrulningskontrollen omfattede ingen fysisk RFID-registrering.

## SmartLocker V3 adgang og gendannelse

Styringsforløbet bruger Azure til RFID-autorisation og holdbare udlån, Pi
til lokal journal og kamera og ESP32 til fysisk låge, relæ og
lokal gendannelsestilstand. En administrator kan afstemme journal og
beholdning i dashboardet. Den eksisterende klima- og kontaktintegration
bevares. [Udrulning efter review](CABINET_INTEGRATION.md)

Kontroller bestod med 92 Vitest-tests på isolerede PostgreSQL 17-databaser,
10 Chromium-prøver, 88 Pi-tests, 39 kameratests og 17 simulatortests.
Produktionsbuild, typecheck, lint, Drizzle, Compose og sikkerhedsscriptet
bestod. En isoleret ende-til-ende-prøve brugte autentificeret TLS-Mosquitto,
Pi-gateway, web-API over loopback og PostgreSQL. Den simulerede ESP32 og
kameraet. Prøven gennemførte journalsynkronisering af 11 poster, manuel
afstemning, et udlån, en aflevering, dubletter og broker-/internetudfald.
Den fysiske ESP32, Pi-kameraet og låsen afventer acceptprøven efter review.

## Åbne beslutninger og næste milepæle

- Aftal kontogendannelse, administrator-MFA, datalagring og godkendt backup-/restore-proces, før persondata lægges ind i et delt miljø.
- Implementér autoriseret, transaktionel udlåns- og returneringslogik. Lås udstyrsrækken, før et lån oprettes, og aftal tilladte statusovergange.
- Afklar HTTPS-ingress, databaseversioner, image-scanning, pålidelig rate limiting og enhedsidentiteter før drift. Ingen offentlig endpoint er blevet publiceret i denne iteration.
- Fastlæg datamaster og synkronisering mellem central database og lokal SQLite. Afprøv enhedstelemetri og fysisk sikker adfærd ved strøm- og netværkstab, før låsestyring tilføjes.

## Træningsbilleder fra skabets kamera

[AI-træning](AI_TRAINING.md) er et særskilt administratorflow. Stillbilleder eksporteres i sessionsopdelte datasæt. Modellen trænes kun på en laptop.
