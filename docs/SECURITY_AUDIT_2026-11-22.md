# Sikkerhedsaudit af Smart Udlejningsskab

**22. november 2026 · Lokal arbejdskopi på main ved 2ed3d21.** Kun README og .gitignore var sporet, begge med lokale ændringer. Commit-ID'et alene kan derfor ikke genskabe undersøgelsen. Revisionen omfatter Next.js, React, Better Auth, Drizzle, SQL 0000–0002, PostgreSQL-roller, testkode, npm-lås, Dockerfile, Compose og Git-/Docker-ignore. Auditen fra 19. november beskriver en tidligere prototype.

## Trusselsmodel og angrebsflade

De relevante aktører er en anonym besøgende, en låner med session, en administrator, webprocessens databaserolle og en særskilt databaseejer. Browserinput og videresendte headere er utroværdige. Administratorsessionen giver adgang til alle lånerprofiler. Brugerområdet læser lån med bruger-ID fra sessionen. Kun ejeren kører migrationer. En kompromitteret webproces kan læse credentials-tabellen og sessionsdata, oprette sessioner og tilføje auditposter. Databasegrants begrænser efterfølgende ændring eller sletning af audit. Webaudit alene beviser derfor ikke integritet ved tab af selve webprocessen.

| Indgang | Tilladte operationer og kontrolpunkt |
| --- | --- |
| Forside, /login | Offentlig HTML og loginformular. Login bruger e-mail og adgangskode. |
| /bruger | Gyldig aktiv session. Udlån filtreres i SQL med sessions-ID. |
| /admin og undersider for udstyr, udlån, hændelser og brugere | Adminlayout og sider bruger adminForPage. Statisk navigation tildeler ingen rettigheder. |
| POST /api/auth/sign-in/email og /api/auth/sign-out | Eksakt origin. Login accepterer valideret JSON. Wrapperen returnerer tomt svar og kun nødvendige cookie-/rate-headere. Øvrige auth-stier afvises. |
| saveEquipment og saveUser | Server Actions kontrollerer origin, sessionsrolle og måltype. Skriveoperationer validerer data og bruger transaktioner. Almindelig brugeroprettelse kan kun tildele borrower. |
| ops migrate og create-admin | Særskilt driftskommando, ejerforbindelse, adgangskode via stdin. Ingen HTTP-rute giver adgang til kommandoen. |

## Fund og rettelser

| Prioritet | Observation | Ændring og kode |
| --- | --- | --- |
| P1 | Udstyrsmutation stolede på en tidligere sessionskontrol. En allerede igangværende handling kunne fortsætte, efter aktørens konto var deaktiveret. | changeEquipment genlæser aktiv administrator med FOR SHARE inde i skrivetransaktionen. En samtidig deaktivering og udstyrsændring får en databasebestemt rækkefølge. lib/data.ts. |
| P1 ved ekstern adgang | Auth-wrapperen videresendte indgående headere direkte. Better Auths installerede standard bruger X-Forwarded-For til rate-limit-nøglen. Der var ingen verificeret betroet proxy i projektet. | Auth-wrapperen konstruerer en request ud fra den konfigurerede origin og en eksplicit headerliste. Auth læser ingen klient-IP-headere. Lokalt deles loginbudgettet på fem pr. minut pr. proces. Dette kan begrænse andre legitime brugere. En delt limiter og betroet ingress kræver en driftsbeslutning. lib/auth.ts og app/api/auth/[...all]/route.ts. |
| P2 | Auth-ruten kontrollerede den deklarerede længde før JSON-parsing af en klonet request. Applikationen talte ikke selv de modtagne bytes. | Login læser højst 4096 bytes ind i en fast buffer, stopper ved overskridelse og accepterer kun gyldig UTF-8, JSON og det forventede skema. Server Actions har en konfigureret kropsgrænse på 32 KiB. |
| P2 | Den tidligere CSP begrænsede framing, men havde ingen scriptregel. | proxy.ts sætter en ny tilfældig nonce pr. dokumentrequest og leverer politikken til både Next-renderer og browser. Produktionsscripts kræver nonce eller tillid fra en nonce-godkendt loader. Layoutet renderes dynamisk, også på forsiden. Udviklingsserveren tillader eval til udviklingsværktøjer. |
| P2 | Udstyrshandlingens mål var kun TypeScript-typet. En ukendt handling faldt ind i opdateringsgrenen. | Et strikt runtime-skema validerer handling og UUID før databaseadgang. app/admin/udstyr/actions.ts. |
| P2/P3 | Ingen HSTS-konfiguration for fremtidig HTTPS-origin, ingen Permissions-Policy og delvis navnedækning af lokale nøglefiler. | HSTS styres af konfigureret HTTPS-origin. Host kontrolleres ved konfigureret origin. Kamera, mikrofon og geolocation er slået fra. Ressourcepolitik er same-origin. Git og Docker udelukker desuden .ssh, .docker og konventionelle ECDSA-/DSA-nøglefiler. |

## Netværk og drift

Standard-Compose publicerer kun web som 127.0.0.1:3000 på værten. Inde i containeren skal Node lytte på 0.0.0.0:3000. Lokal npm dev/start binder til 127.0.0.1. PostgreSQL har ingen publiceret port. Services deler Compose-projektets standardnet. Det er et bridge-net med intern tjenesteopdagelse, uden konfigureret egress-isolation. Der er ingen reverse proxy, host-network, privileged, Docker-socket eller debugger i konfigurationen. Database-healthcheck kontrollerer readiness. Web og ops kører som node med skrivebeskyttet rodfilsystem, tmpfs, cap_drop ALL og no-new-privileges. PostgreSQL kræver skrivbart datalager. Web og ops deler image, og driftsscript og migrationsfiler findes derfor også i webimaget.

Før test gav filtreret docker ps ingen kørende projektcontainere (projektnavn, arbejdsmappe og projektrelateret image/navn). ss -Hltn viste ingen lytter på 3000, 5432 eller 9229 i værtens netværksnavnerum. Observationen er et øjebliksbillede. Den fastslår hverken ekstern firewalladgang eller konfiguration i andre miljøer. Testcontainerne brugte udelukkende deres eget loopback-net, uden portpublicering.

## Databaserevision

0002 tilføjer active med standard true og fire enum-værdier, kolonnegrants, policies for auth_accounts og en trigger for sessionsindsættelser. Ingen eksisterende profil-, credential- eller lånerækker fjernes af migrationen. Bruger-UUID og fremmednøgler bevares. Deaktivering sletter de berørte sessioner i samme transaktion som status og audit. Sessionsindsættelse låser den aktive brugerrække, og kontomutationer serialiserer kontrollen af sidste aktive administrator. Webrollen kan ikke skrive rollefeltet eller redigere og slette audit med de tildelte grants. Tabellen auth_accounts begrænser runtime-indsættelse til credential for en låner med matchende konto-ID.

DDL kan tage låse. Ny appkode kræver den migrerede kolonne. Gammel kode håndhæver ikke hele den nye kontolivscyklus. Koordinér backup, verificeret restore, ejerstyret migration og skift af webversion i et aftalt vindue. Ingen migration blev sendt til driftsdatabasen.

## Trusselsoversigt

Kategorierne følger [OWASP Top 10 2025](https://owasp.org/Top10/2025/) og [API Security Top 10 2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/). Vurderingen er projektspecifik.

| Scenarie | Status og afgrænsning |
| --- | --- |
| A01/API1/API3/API5, IDOR, mass assignment, rolleeskalering | Afbødet ved serverroller, sessionsbaseret lånefilter, eksplicitte formularfelter, UUID, DB-grants og kontostatus. Administrator kan tilsigtet redigere andre konti. |
| A07/API2, sessionsmisbrug og login | Afbødet med Better Auth, scrypt, faste otte timers sessioner, cookie uden klientrolle, lukket registrering og revocation. En stjålet gyldig session er fortsat anvendelig før udløb eller tilbagekaldelse. MFA og timingbaseret kontoopregning kræver yderligere verifikation. |
| A05, SQL, XSS, header- og struktureret input | Afbødet med parametriseret Drizzle/SQL, bogstavelig strpos-søgning, JSX-tekst, nonce, strict schemas og faste redirects. Auditbeskrivelser for udstyr indeholder brugerindtastet navn som data. Ingen rå HTML-rendering eller SQL-strengsammenkædning fundet i de gennemgåede dataveje. |
| Kommando-, sti-, template-injection og usikker deserialisering | Ingen identificeret applikationsvej fra request til kommandofortolker, frit filnavn, eksekverbar skabelon eller deserialisering af eksekverbare objekter. Dynamiske sidestier bruger validerede UUID'er. |
| A02/A04/API8, host, TLS, cache, downgrade og proxygrænse | Delvist afbødet i appen. Relative browserkald, fast auth-origin, Secure på HTTPS og private svar. TLS-version, certifikatkæde, HTTP-redirect, ingress-cache, HSTS over reel TLS og parseroverensstemmelse ved request smuggling kræver godkendt ingress. Der er ingen TLS-terminator i denne Compose-fil. |
| A06/A10/API4/API6, ressourceforbrug og fejl | Relevant. Kropsgrænser, rate limiting, afgrænsede søgeresultater og generiske klientfejl. Timeout for langsomme requests, samlet trafikbudget og flere instanser er driftsopgaver. Ingen belastningsprøve. |
| A08/A09, race, auditbypass og logmanipulation | Afbødet på den almindelige skrivevej med transaktioner og låse. Runtime kan tilføje auditposter. Login-overvågning, uafhængig logmodtager og alarmering er åbne. |
| A03/API9, leverandørkæde og inventar | Relevant. npm-lås, npm ci og afgrænset buildkontekst. Ingen GitHub Actions-workflow i arbejdskopien. Bevægelige baseimage-tags, OS-pakker, fjernrepoets regler og registry-proveniens kræver yderligere verifikation. |
| API7/API10, SSRF og eksterne API-svar | Ingen identificeret brugerbestemt outbound-adresse eller ekstern dataadapter i de aktuelle funktioner. Revurder ved Azure/Pi-integration. RFID, MQTT og firmware er fremtidige grænser. |

## Secrets og forsyningskæde

En lokal undersøgelse af filnavne og udvalgte mønstre for private nøgler, tokens og database-URL'er gav ingen kandidater i de 76 gennemgåede projektfiler ved kontrollen. Genererede mapper, afhængigheder og Git-objekter var undtaget. Ingen værdier blev udskrevet. git check-ignore verificerede lokale miljøfiler og eksempler på nøgle-/Docker-konfiguration. Dockerbygget har apps/web som kontekst. Mønstre kan overse credentials med vilkårlige navne eller formater. Historiske og eksterne secrets samt værtsbrugerens hjemmemappe ligger uden for denne undersøgelse.

Låsen angiver installationscripts for esbuild (og Drizzle Kits esbuild) og fsevents. npm ci er en tillidsgrænse under build. npm outdated for better-auth, next, drizzle-orm og postgres viste Better Auth 1.7.27 mod installeret 1.7.26 og postgres 4.1.1 mod direkte 3.4.9. Vurdér patchens ændringslog og kompatibilitet inden versionsskift. Der blev ikke opgraderet pakker.

## Reproduktion og kontrolgrænser

Kør fra apps/web med Node 22 og installerede afhængigheder fra låsefilen. Byg i en separat mappe med plads til build-output. Denne kørsel brugte følgende kommandoer med en midlertidig mappe i /dev/shm.

~~~bash
web=$(pwd -P)
audit_dir=$(mktemp -d /dev/shm/skab-verified.XXXXXXXX)
cp -r app components db drizzle lib scripts proxy.ts package*.json *.config.* tsconfig.json "$audit_dir/"
ln -s "$web/node_modules" "$audit_dir/node_modules"
(cd "$audit_dir" && TMPDIR=/dev/shm NEXT_TELEMETRY_DISABLED=1 npm run build -- --webpack)
bash scripts/security-check.sh "$audit_dir"
~~~

Testscriptet kræver Docker på den lokale Unix-socket og de lokalt tilgængelige images postgres:17-bookworm og smart-udlejningsskab-web:iteration2-check. Sidstnævnte leverer Node-runtime. Testene indlæser arbejdskopiens kode og dens låste afhængigheder. Scriptet opretter en frisk PostgreSQL-container med tmpfs, kontrollerer network=none, nul portbindings og tomt public-skema. Testprocessen deler kun dette netværksnavnerum. HTTP-kontrollen kontrollerer også, at alle netværksinterfaces er interne. Den bruger testappens loopback på port 3000. Driftsdatabasen og værtens lyttere indgår ikke i testen.

Databaseprøven kontrollerer en frisk Drizzle-migration og bruger de eksisterende tests for FK, grants, atomisk skrivning, auditrollback, dubletter, låneejerskab og udstyr. Ekstra prøver dækker bogstavelige søgetegn, konkurrerende kontomutationer og sessionsindsættelser. En separat skab_upgrade-database får SQL 0000 og 0001, syntetiske credentials, brugere og lån og derefter SQL 0002. Det afprøver SQL-opgraderingen med data. Selve opgraderingen af en eksisterende Drizzle-journal blev testet i weekendssprintet.

Ved de første forsøg kunne runneren ikke oprette en cachemount på en read-only afhængighedsmappe. Den efterfølgende placering af afhængighederne brød Node-modulopløsningen. Begge opsætningsfejl blev rettet i testscriptet. En mellemkørsel havde 13 beståede, én fejlet og 12 oversprungne tests samt en suite med importfejl. Der manglede en kopieret proxy.ts, og en test-hook returnerede en mock som oprydningsfunktion. Begge fejl blev rettet før gentagelsen.

## Driftsbeslutninger

1. Godkend backup, afprøvet restore, tidspunkt og ejerforbindelse for migration 0002 i det eksisterende miljø. Beskyt også dumps med hashes og sessionsdata.
2. Fastlæg HTTPS-ingress, TLS 1.2/1.3, certifikatvalidering, viderestilling til den kanoniske HTTPS-origin og afvisning af ukendte hosts, før ekstern adgang. Aftal betroede klient-IP-oplysninger og delt rate limiting. Test hele proxykæden i et godkendt miljø.
3. Aftal kontogendannelse, administrator-MFA, logadgang, alarmering og opbevaring med skolen før deling af persondata. Godkend eventuelle image-/dependencyændringer og kontrollér OS-pakkerne.
4. Browserhåndhævelse af CSP på mobil og desktop, navigation og hydration kræver en browserprøve. HTTP-observationer alene kan kontrollere markup og headere. Ingen ekstern TLS-, smuggling-, brute-force-, belastnings- eller udnyttelsesprøve er udført.

## Kontroljournal

Linux, Node 22.23.5, npm 10.9.9, Compose 5.1.3 og Vitest 5.1.1. Lokale testimages havde ID-præfikser 837bed187828 (PostgreSQL 17) og c75c296d3116 (Node). Udgangspunkt og ændringer er angivet øverst. For tests, build og statisk kontrol gælder nedenstående arbejdskopi.

| Kommando og kontekst | Bestået | Fejlet | Oversprunget | Observation |
| --- | ---: | ---: | ---: | --- |
| npm run typecheck, apps/web | 1 | 0 | 0 | Next-rutetyper og tsc |
| npm run lint, apps/web | 1 | 0 | 0 | ESLint med nul tilladte advarsler |
| node node_modules/vitest/vitest.mjs run, lukket namespace uden DB-URL'er | 16 | 0 | 12 | Samme testfiler som DB-kørslen |
| node node_modules/vitest/vitest.mjs run med separate TEST_OWNER_URL og TEST_APP_URL | 28 | 0 | 0 | Seks testfiler. Omfatter også Secure-cookie ved konfigureret HTTPS, ny sessionscookie ved nyt login samt samtidig beskyttelse af sidste administrator |
| npm run build -- --webpack, ren midlertidig mappe | 1 | 0 | 0 | Dynamiske sider og Next-proxy bygget. Turbopack og Docker-imagebuild blev ikke gentaget i auditen |
| ./node_modules/.bin/drizzle-kit check, apps/web | 1 | 0 | 0 | Konsistenskontrol af migrationsmetadata |
| docker compose config --quiet, rod med POSTGRES_PASSWORD, SKAB_DB_PASSWORD og BETTER_AUTH_SECRET sat til placeholder | 1 | 0 | 0 | Validering uden udskrift af miljø |
| npm audit --registry=https://registry.npmjs.org --fetch-retries=0 --fetch-timeout=12000 --json | 1 | 0 | 0 | Registry-resultat 0 ved alle alvorligheder for hele træet |
| npm audit --omit=dev --registry=https://registry.npmjs.org --fetch-retries=0 --fetch-timeout=12000 | 1 | 0 | 0 | 0 rapporterede advisories for driftsafhængigheder |
| npm outdated better-auth next drizzle-orm postgres --registry=https://registry.npmjs.org --fetch-retries=0 --fetch-timeout=12000 | — | — | — | Exit 1 angav tilgængelige versioner. Oplistning ovenfor |

Til eksponeringskontrollen blev der brugt ss -Hltn samt docker ps med filter på com.docker.compose.project=skab og com.docker.compose.project.working_dir=/home/kalle/Skab. Git-status blev læst med git status -sb og git diff --check. Ingen staging eller fjernoperation.

Fingeraftryk for Git-kandidater under apps/web, compose.yaml og infra/postgres på testtidspunktet: `22c4ae2205fe16146a638042c07a66a4e1ca1d2797a04ae64293002fa54af9c7`. Det kan beregnes fra repositoryets rod med `git ls-files -co --exclude-standard -z -- apps/web compose.yaml infra/postgres | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum`.

Den første HTTP-prøve forventede altid 307 ved anonym adgang. En streamet Next-side returnerede 200 efter at have sendt loading-grænsen. Den korrigerede prøve kontrollerer både almindelig redirect og browserens konkrete meta-refresh-destination i streamet HTML og afviser HTML med testkontienes e-mail.

**Afsluttende isoleret HTTP- og opgraderingsprøve bestod** med exit 0 fra security-check.sh. Testen verificerede den bevarede lånerelation efter 0002, login med den oprindelige testadministrators credential, afvisning af anonym og låner på adminruter, sessionstilbagekaldelse ved logout, private cacheheadere, escaped lagret profiltekst, tomme auth-svar, ens status og tom krop for ukendt konto og forkert adgangskode samt 405 på GET til login. Noncen skiftede mellem requests og matchede alle script-tags på den returnerede loginside. HTTP-prøven er én særskilt kontrol ud over de 28 Vitest-tests. Den kontrollerede hverken responstidslighed eller faktisk scriptudførelse i browseren.

**CONDITIONAL PASS.** Ingen kendte uafhjulpne P0- eller P1-fund i den verificerede lokale applikationsvej. Produktions-TLS, distribueret rate limiting, browsersluttest, restore og imagesikkerhed er åbne. Ændringerne er lokale. Driftsmigration, infrastrukturændringer og deployment afventer særskilt godkendelse.
