# Sikkerhedsaudit af iteration 1

**19. november 2026 · Smart Udlejningsskab**

## 1. Scope og metode

Audit af den lokale arbejdsmappe, herunder iteration 1-filer, der endnu ikke ligger i Git-historikken. Kodegennemgangen dækkede Next.js-sider, komponenter, datamodeller og tests, npm-manifest og låsefil, Dockerfile, Compose, ignore-regler samt lokal Git-konfiguration og alle commits nået fra lokale refs. Automatiske kontroller omfatter npm-advisories, mønsterbaseret secretsøgning, build, tests og lokal runtime-verificering. Arkitekturgennemgangen dækkede de planlagte grænser mellem browser, Azure, Raspberry Pi, MQTT og ESP32. Se [trusselsmodellen](THREAT_MODEL.md).

Risikoniveauerne er Critical, High, Medium, Low og Informational. Vurderingen tager højde for sandsynlighed, eksponering og konsekvens i den relevante fase. Ingen Critical eller High blev bekræftet i den nuværende prototype. Krav til reel drift er særskilt angivet.

## 2. Fund og rettelser

| ID og niveau | Evidens og konsekvens | Status |
| --- | --- | --- |
| A01 · Medium | Oprindelig Compose publicerede `3000:3000` uden værts-IP. Next.js' oprindelige npm-scripts angav heller ingen loopback-binding. Dette kunne gøre en demo uden login tilgængelig på skolens netværk afhængigt af vært og firewall. | Rettet. Compose og lokale npm-scripts binder til `127.0.0.1`. Runtime lytter internt i containeren. |
| A02 · Medium nu, High med private data eller reelle handlinger | `app/admin/layout.tsx` viser en demomarkering, og adresserne kan åbnes direkte uden session eller rolle. `lib/data.ts` bruger fiktive data og ingen skrivende handlinger. | Kendt begrænsning. Loopback reducerer eksponeringen. Adgangskontrol er en forudsætning for reel administration. |
| A03 · Low | Oprindelig webkonfiguration manglede eksplicit beskyttelse mod framing og MIME-sniffing og lod frameworkets identifikationsheader stå som standard. | Rettet i `apps/web/next.config.ts`. Begrænset CSP, `X-Frame-Options`, `X-Content-Type-Options` og `Referrer-Policy`. `X-Powered-By` er slået fra. Scriptkilder er ikke reguleret af denne CSP. |
| A04 · Low | Oprindelig runtime var non-root og uden Docker-socket, mounts eller privileged mode, men havde skrivbar rod og Dockers standard-capabilities. Filer under appen var ejet af runtime-brugeren. | Rettet. Standalone-runtime med root-ejede appfiler, non-root proces, read-only rod, cap-drop ALL, no-new-privileges og en afgrænset tmpfs. |
| A05 · Low | Lokale miljøfiler var delvist udelukket, mens private nøgler og lokale npm-credentials kunne ende i Git eller Docker-kontekst ved fejl. `COPY . .` kopierer den inkluderede kontekst til builderen. | Rettet for almindelige filnavne i begge ignore-filer. Der blev ikke fundet credentials i den undersøgte kodehistorik. |
| A06 · Informational | Alle fem sider bruger statiske, fiktive data. Lokal HTTP-test målte `Cache-Control: s-maxage=31536000` på alle fem ruter. | Åbent krav før private data. Brug requestbaseret identitet og autorisation. Private svar må ikke indgå i offentlige builds eller delte caches. |
| A07 · Low | ESLint 9.39.5 er markeret udfaset af npm. Baseimage-tagget er en bevægelig Node 22-tag, og et npm-auditresultat dækker ikke OS-pakker eller indlejrede komponenter uden for låsefilen. | Åben vedligeholdelse. Planlæg kompatibel lint-opgradering, scan det endelige image og etabler en kontrolleret rebuild-proces. |

Se [Dockers dokumentation om portpublicering](https://docs.docker.com/engine/network/port-publishing/) for værtsbindingens virkning. Loopback er tilgængelig for andre processer på samme vært og erstatter ingen brugerautorisation.

## 3. Tekniske observationer

### Next.js og frontend

Demofelter gengives som JSX-tekst. Der blev ikke fundet usikker HTML-rendering, brugerbestemte linkmål, inputformularer, skrivende routes, Server Actions eller databasekald, der kræver applikationsspecifik XSS-, CSRF- eller injection-validering i denne fase. TypeScript-typer kræver særskilt runtimevalidering, når datakilden bliver ekstern. Navigationens `usePathname` bruges til aktiv markering. Der var ingen eksponering gennem `NEXT_PUBLIC_*` og ingen eksplicit aktivering af browsersourcemaps. Frameworkets fejlsti testes med en lokal 404. Tjenesten har ingen applikationsspecifik fejllogning med credentials. HSTS og fuld script-CSP skal afklares ved et senere HTTPS-deployment.

### Afhængigheder

`npm audit --json` og `npm audit --omit=dev --json` rapporterede begge nul kendte sårbarheder. Den fulde låsefil indeholder 439 pakkeoptegnelser, inklusive transitive og valgfri pakker. De registrerede registry-URL'er bruger npm's offentlige registry. Seks Tailwind/WASM-optegnelser ligger i et bundle og har ingen separat integritetspost. Direkte runtimepakker er Next.js 16.4.6, React 19.3.1 og React DOM 19.3.1. Den lokale `npm ls --depth=0` rapporterede også to ekstra installationer (`@emnapi/runtime` og `@img/sharp-wasm32`). Docker bygger reproducerbart med `npm ci` fra låsefilen. Ingen pakkeversioner blev ændret.

Udvalgte advisories fra Next.js for billedeoptimering, response forwarding og Cache Components blev sammenholdt med den låste version. Version 16.4.6 er nyere end de oplyste patches 16.4.1 og 16.4.5. Koden har heller ingen billedkomponenter, cachefunktioner med binære argumenter eller ruter, der videresender upstream-svar. [GHSA-2464-fhr4-w9xw](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw), [GHSA-7qx7-33qx-rqx2](https://github.com/vercel/next.js/security/advisories/GHSA-7qx7-33qx-rqx2), [GHSA-pc58-hwjq-p385](https://github.com/vercel/next.js/security/advisories/GHSA-pc58-hwjq-p385), [GHSA-rhh4-g77r-r9qj](https://github.com/vercel/next.js/security/advisories/GHSA-rhh4-g77r-r9qj)

### Git og byggekæde

Mønstersøgning på kandidatfiler i arbejdsområdet og i den ene commit nået fra lokale refs gav ingen match for de kontrollerede tokenformater, private nøgleblokke og typiske hardcodede credentials. Følsomme filendelser blev kontrolleret blandt kandidater til Git. Lokal Git-konfiguration pegede på SSH-fjernrepo uden indlejret credential i URL'en. Test af ignore-regler dækkede lokale env-filer, nøglemateriale og `.npmrc`, og `.env.example` var fortsat tilladt i Git. En mønstersøgning kan overse formater, ignorerede filer, slettede refs og andre historikker. Driftscredentials skal tilføres uden om buildet.

## 4. Verificering

Kontrollerne blev kørt på Linux med Node.js 22.23.5, npm 10.9.9 og Docker Compose 5.1.3.

| Kontroltype | Kontrol | Resultat |
| --- | --- | --- |
| Kodegennemgang | Web, Docker, konfiguration, Git og planlagte tillidsgrænser | Fund A01–A07 og [STRIDE-vurdering](THREAT_MODEL.md). |
| Automatiseret scanning | `npm audit --json` og `npm audit --omit=dev --json` | Begge bestod med nul rapporterede sårbarheder. |
| Automatiseret mønstersøgning | Git-kandidater og lokal historik | Ingen match for de undersøgte credentials. De kontrollerede ignore-eksempler gav forventet resultat. |
| Kvalitetskontrol | `npm run typecheck`, `npm run lint`, `npm test` | Bestået. 4 af 4 tests bestod. |
| Kvalitetskontrol | `npm run build` | Bestået. Fem statiske app-ruter blev genereret. |
| Lokal runtime | HTTP-test af `npm start` på IPv4-loopback | Fem sider og et CSS-aktiv returnerede 200. Sikkerhedsheaders og fravær af `X-Powered-By` og `Set-Cookie` blev verificeret på alle fem sider. Ukendt rute gav 404 uden synlig stack trace. `POST /admin` gav 405. |
| Konfigurationskontrol | `docker compose config --quiet` og inspektion af opløst Compose-konfiguration | Bestået. Portbinding, read-only, cap-drop og no-new-privileges blev bekræftet i konfigurationen. |
| Docker-build | `docker compose build web` | Bestået. Image med Node.js 22 og Next.js standalone blev bygget. Ældre, genskabelig byggecache fra projektet blev ryddet for at frigøre diskplads. |
| Container og netværk | Compose-opstart, Docker-inspektion og TCP fra samme vært | Bestået. Port 3000 var publiceret på IPv4-loopback. Forbindelse til værtens ikke-loopback-IP på samme port blev afvist. Runtime kørte som `node` med skrivebeskyttet rodfilsystem, `CapEff=0` og `NoNewPrivs=1`. |
| Container og HTTP | Samme positive og negative HTTP-kontroller som for lokal runtime | Bestået. Fem sider og CSS gav 200, sikkerhedsheaders var til stede, ukendt rute gav 404 uden synlig stack trace, og `POST /admin` gav 405. |

## 5. Restrisiko, afgrænsning og anbefalinger

- Prototypen er egnet til afgrænset udvikling med fiktive data på en betroet vært uden offentlig proxy. Lokale brugere kan fortsat nå demoen. Der er ingen realtidsstatus, login eller autorisation.
- Før offentlig eksponering skal gruppen afklare publikumsadgang og godkende deployment med HTTPS, ingress-begrænsning, gennemgåede headers, sårbarhedsscanning af imaget og driftsovervågning. Beskyt reelle administrationsruter og private data med etableret identitet, serverautorisation og privat cachepolitik.
- Før adgang til virkelige udlån skal gruppen aftale API-kontrakt, inputskemaer, rolle- og ejerskabstest, sessionsikkerhed og logning uden følsomme værdier.
- Før fysisk låsestyring skal Azure–Pi-forbindelse, enhedsidentiteter, MQTT-ACL'er, kommandofriskhed, revisionsspor og fysisk statusbekræftelse verificeres. Test fejltilstande for replay, retention, genstart, strøm- og netværkstab, og godkend nødadgang og personsikkerhed.
- Auditen udfører ingen ekstern scanning, aktiv sårbarhedsreproduktion, separat OS-/imagescanning, browserbaseret CSP-test eller hardware-, Azure-, MQTT- og identitetstest. Fjernrepoets historik, værtsfirewall og netværkspolitik på skolen er ikke verificeret. Kontrollerne er et projektspecifikt udsnit af sikkerhedsarbejdet.
