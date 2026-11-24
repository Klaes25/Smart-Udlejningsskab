# Instruktioner til Codex

## Formål og arbejdsform

Smart Udlejningsskab er et tværfagligt eksamensprojekt på 3. semester af IT-teknologuddannelsen på Zealand. Studerende skal på sigt kunne låne og aflevere skolens udstyr via en mobilvenlig webapp, mens personale kan administrere udstyr og følge hændelser.

Læs [projektkonteksten](docs/PROJECT_CONTEXT.md) og [beslutningsloggen](docs/DECISIONS.md) før ændringer. Inspicér Git-status og eksisterende kode. Prioritér simple, testbare løsninger og små iterationer med tydelig afgrænsning. Hold normal drift fri for demonstrationsdata. Brug testposter i isolerede testdatabaser. Angiv kun en integration som fungerende, når den er verificeret.

## Arkitektur og mapper

- `apps/web/` indeholder Next.js App Router, TypeScript og Tailwind CSS. Sider bruger serversidens datagrænse i `lib/data.ts`. PostgreSQL 17, Drizzle og postgres.js håndterer persistens. Versionsstyr migrationer i `apps/web/drizzle/`. Hold visning, domænemodeller og datakilder adskilt.
- `services/local-api/` er for den planlagte Python/FastAPI-tjeneste på Raspberry Pi. Pi skal køre Mosquitto, modtage sensorobservationer via MQTT og håndtere lokal tilstand i SQLite.
- `firmware/esp32/` er for planlagt firmware til lås, sensorer og MQTT.
- `infra/postgres/` initialiserer databaserollen i udviklingsmiljøet. Azure er planlagt til webapp/PWA, dashboard, API, autentificering og central database.
- `docs/` beskriver projektstatus og beslutninger. Compose i roden driver udviklingsmiljøet på Linux-skoleserveren.

Ved ændringer på tværs af web, Pi og firmware skal afsender og modtager dele et beskedeksempel og de forventede fejltilstande. Brug [gruppens integrationsplan](docs/PROJECT_CONTEXT.md#første-fælles-prøve), [Pi-vejledningen](services/local-api/README.md) og [firmwarevejledningen](firmware/esp32/README.md). Browseren bruger den centrale backend. Hold MQTT og enhedscredentials på enhedsnettet og de ansvarlige servere. Angiv i testresultatet, hvilke led der kørte på hardware, og hvilke der brugte testdata.

## Kode og kvalitet

- Brug TypeScript strict og eksplicitte typer ved datagrænser. Validér fremtidige API-svar ved systemgrænsen, fordi statiske typer ikke validerer indgående data.
- Genbrug eksisterende komponenter. Brug danske UI-tekster, semantisk HTML, synlig tastaturfokus og statuslabels, der kan forstås uden farver.
- Hold afhængigheder få, opdatér låsefilen ved ændringer, og brug Node.js 22 for webappen.
- Dæk væsentlige beregninger og fejltilstande med målrettede tests. Kør relevante npm-kontroller og Compose-konfigurationskontrol. Registrér faktisk udførte tests og deres resultater, inklusive blokerede kontroller.
- Opdatér README, når opstart eller arbejdsgange ændres. Opdatér projektkonteksten ved væsentlige ændringer. Registrér arkitekturbeslutninger med dato, begrundelse og konsekvenser.

## Security First

Læs [sikkerhedsgrundlaget](docs/SECURITY.md) og [trusselsmodellen](docs/THREAT_MODEL.md) ved ændringer af adgang, datakilder, netværk eller enheder.

### Secure by Design

- Indarbejd sikkerhed fra designfasen. Brug least privilege, defense in depth og deny-by-default. Sikkerhedskritiske handlinger skal fejle sikkert.
- Validér data ved alle tillidsgrænser, herunder browser, eksterne API'er, MQTT og ESP32. Begræns netværksadgang og eksponér kun nødvendige services og porte.
- Skeln mellem autentificering, autorisation og auditlogning. Brug etablerede protokoller, biblioteker og kryptografi.

### Secrets og konfiguration

- Hardcod og commit aldrig adgangskoder, API-nøgler, tokens eller andre credentials. Brug miljøvariabler på serversiden eller en sikker secret-tjeneste. Commit kun ufarlige pladsholdere i `.env.example`.
- Hold secrets ude af klientkode, buildlag, logs, fejlbeskeder og testresultater. Kontrollér Git- og Docker-ignore-regler for lokale miljøfiler og nøglemateriale.

### Web og API

- Validér input på serveren med skemaer og grænser. Brug sikker tekst-rendering og parametriserede databasekald mod XSS og injection. Beskyt skrivende endpoints mod CSRF, hvor sessionsmodellen kræver det.
- Brug HTTPS eksternt, passende sikkerhedsheaders og cachepolitik. Private svar må ikke deles med andre brugere. Brug sikre sessionscookies med passende Secure, HttpOnly og SameSite ved cookie-baseret login.
- Håndhæv roller og objektejerskab server-side. Adskil administratorer og brugere. Navigation er ingen sikkerhedsgrænse. Reelle administrationshandlinger kræver godkendt adgangskontrol. Adskil testidentiteter og driftsdata.

### Docker og infrastruktur

- Foretræk non-root og minimale, vedligeholdte images. Begræns filsystemadgang og Linux capabilities. Undgå privileged mode og Docker-socket i applikationscontainere. Giv kun nødvendige skriverettigheder.
- Hold porte og netværksadgang på et minimum. Hold afhængigheder og images opdaterede gennem kontrollerede opdateringer og verificér konsekvenserne.

### MQTT, Raspberry Pi og ESP32

Disse krav gælder fremtidigt design. Projektet har endnu ingen låse- eller enhedsintegration.

- Kun en autoriseret backend må anmode om oplåsning. ESP32 skal validere kommandoens afsender, indhold, mål og friskhed ved hjælp af en etableret sikkerhedsløsning. Topic alene beviser ingen identitet.
- Brug MQTT-autentificering, transportbeskyttelse og topic-baserede ACL'er med afgrænsede klientrettigheder. Gamle, retained, udløbne og gentagne oplåsningskommandoer skal afvises.
- Gør alle oplåsningsforsøg sporbare. Skeln mellem anmodning, afvisning og fysisk sensorbekræftelse. Vis ukendt eller forældet telemetri tydeligt.
- Netværksfejl må aldrig medføre automatisk oplåsning. Dokumentér sikker tilstand ved genstart, fejl og forbindelsestab. Inddrag fysisk nødadgang, strømsvigt og personsikkerhed i hardwaredesignet.

### Sikkerhed i udviklingsprocessen

1. Identificér sikkerhedsrisici.
2. Vurdér tillidsgrænser og adgangsrettigheder.
3. Implementér relevante sikkerhedsforanstaltninger.
4. Tilføj relevante positive og negative tests.
5. Dokumentér udførte kontroller, resultater og begrænsninger.
6. Opdatér sikkerhedsstatus og trusselsmodel ved relevante ændringer.

Brug [OWASP ASVS](https://asvs.owasp.org/) og [OWASP Top 10](https://owasp.org/www-project-top-ten/) som referencer. Påstå kun efterlevelse med dokumenteret grundlag.

## Database og test

- Hold PostgreSQL privat og brug en separat runtime-rolle. Ændr rettigheder eksplicit via migration. Kør migrationer med ejerforbindelsen som en særskilt operation.
- Brug Zod til runtimevalidering og Drizzle til parametriserede queries. Gem udstyrsmutationer og audithændelser atomisk. Ved fremtidig udlånsstyring skal en transaktion kontrollere den låste udstyrsrække.
- Brug Better Auth til sessionsidentitet og kontrollér rollen på serveren ved læsning og skrivning. Slå offentlig selvregistrering fra.
- Brug Vitest. Kør integrationstests med særskilte credentials og en isoleret, tom PostgreSQL-database. Afprøv migrationer og forbindelsesfejl uden at ændre driftsdata.

## Git og samarbejde

Bevar eksisterende arbejde og hold ændringer inden for opgaven. Brug korte feature-branches og pull requests til fælles gennemgang efter aftale. Undgå destruktive Git-operationer, overskrivning af andres ændringer og automatisk push til `main`. Commit, push og publicér kun efter aftale med brugeren.
