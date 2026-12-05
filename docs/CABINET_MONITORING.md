# Teknisk rapport for skabsovervågning

**5. december 2026 · `feature/cabinet-monitoring`**

## Leverance

- Panelet **Skabe** viser temperatur, luftfugtighed, låge, lås og særskilt online-status for Raspberry Pi og ESP32. Måletid, seneste observation og seneste Pi-kontakt vises separat. Målinger kan være aktuelle, forældede eller ukendte.
- Dashboardet henter et privat øjebliksbillede hvert femte sekund, mens fanen er synlig. En request afsluttes før næste startes. Ved udfald bevares den seneste visning med forældelsesmarkering og gradvist længere retry op til 30 sekunder.
- Temperatur og luftfugtighed har hver en graf for den seneste time, det seneste døgn og de seneste syv dage. Minimum, maksimum og gennemsnit beregnes fra faktiske målinger. Der er huller, hvor tidsintervaller mangler data.
- Administratoren kan gemme grænser pr. skab. Standarderne for advarsel/kritisk er 30/40 °C og 65/80 %. Alarmen eskalerer over grænserne og sænkes, når temperaturen når grænsen minus 1 °C, eller luftfugtigheden når grænsen minus 2 procentpoint. Grænser og alarmovergange føres i auditloggen. Grænserne er foreløbige og de resulterende advarsler er informative.

## Arkitektur og datavej

1. **ESP32 sender til Mosquitto.** SmartLocker V3 i repositoryet forventer DHT22 på GPIO16 og sender gyldige målinger på det eksisterende `locker/<locker_id>/climate` med schema 3 og gyldig tidsmetadata, når den er tilgængelig. ESP32 bruger MQTT TLS, og ACL'en begrænser publicering til skabets ESP32.
2. **Pi modtager fra Mosquitto og gemmer i SQLite.** Pi validerer måleområdet og identiteten, ignorerer genafspillet retained telemetri og gemmer klima i den eksisterende udbakke. Målingens UUID, payload og tid bevares under retry. Pi bruger live-tilstand og Last Will til at rapportere ESP32-kontakt.
3. **Pi sender til den centrale HTTPS API.** `POST /api/pi/haendelser` validerer skabstoken, skab, ESP32-id, schema, værdier og tid. Observationerne gemmes idempotent. Et separat kortlivet HTTPS-heartbeat måler Pi → Azure og sendes uden om køen, så køet historik kan indhentes uafhængigt. Den nyeste måletid afgør snapshot, mens ankomsttid og UUID bruges til deterministisk sortering ved ens måletid. Grænseændringer og klimabatches låser samme skabsrække for at serialisere alarmberegning.
4. **Dashboardet læser fra PostgreSQL.** Beskyttet `GET /api/admin/skabe` leverer øjebliksbillede eller tidsafgrænset historik. Opslag efter sidste observation bruger indekser pr. skab og emne. Historik hentes, når grafen åbnes. Auditloggen bruger den eksisterende hændelsestabel.

## Sikkerhed og dataintegritet

Better Auth beskytter dashboardet og det læsende endpoint. Skrivning kontrollerer origin og aktiv administrator i transaktionen. Både read API og ingestion bruger `private, no-store`. Pi-tokenet og det registrerede firmware-ID binder telemetrien til skabet. Trusted TLS-forbindelser, MQTT ACL, UUID-idempotens, korte heartbeat-frister, requeststørrelsesgrænse og proceslokal rate limiting håndterer tillidsgrænserne. Azure-ingress skal bevare HTTPS, eksisterende sikkerhedsheaders og sin konfigurerede trafikbegrænsning. De specifikke databaserettigheder er dokumenteret i migrationen. [Sikkerhedsgrundlag](SECURITY.md) · [Trusselsmodel](THREAT_MODEL.md)

## Ændrede filer

| Område | Filer |
| --- | --- |
| Dashboard | `apps/web/app/admin/page.tsx`, `skab-actions.ts`, `apps/web/app/globals.css`, `apps/web/components/{cabinet-monitoring,climate-graph,ui}.tsx` |
| API og domæne | `apps/web/app/api/{admin/skabe,pi/haendelser}/route.ts`, `apps/web/lib/{cabinet-climate,cabinet-monitoring,cabinet-state,climate,data,esp32-mqtt,monitoring-response,pi-ingest,presentation,request-limit}.ts` |
| Database og drift | `apps/web/db/schema.ts`, `apps/web/drizzle/0005_cabinet_monitoring.sql`, Drizzle-journal og snapshot 0005, `apps/web/scripts/ops.ts` |
| Pi og broker | `services/local-api/local_api/{app,database,esp32,mqtt_modtager,udbakke,config}.py`, `infra/raspberry-pi/mosquitto/udlaansskab.acl.in`, `opsaet-mosquitto.sh`, `central-api.env.example`, `raspberry_pi/scripts/kamera_service.py` |
| Tests | `apps/web/tests/{cabinet-state,database,pi-ingest}.test.ts`, `apps/web/e2e/{administration,skab}.e2e.ts`, `services/local-api/tests/{test_esp32_mqtt,test_udbakke}.py`, `raspberry_pi/tests/test_kamera_telemetri.py` |
| Dokumentation | Projektets README, Pi-tjenestens README, MQTT-aftale, firmwarevejledning, databasevejledning, beslutningslog, projektkontekst, sikkerhedsgrundlag, trusselsmodel og denne rapport |

## Trinvis udrulning

| Hvornår | Funktioner |
| --- | --- |
| Efter Azure-opdatering | De beskyttede skabskort, polling, historik for gemte data, grænsekonfiguration, audit og migrations- og retentionskommando fungerer uafhængigt af ESP32. Tomme skabe har ukendte tilstande. |
| Efter Pi-opdatering | Pi-heartbeat kan blive online uden ESP32. Ældre central API kan fortsat modtage tidligere aftalte hændelser med schema 3 i venteposition. |
| Når installeret firmware sender kompatible data | SmartLocker V3 kan levere live DHT22, dør og ESP32-status med det eksisterende firmwareimage, TLS-login, CA og firmware-ID. Den ældre danske MQTT-aftale kan levere de aftalte låge-, låse- og forbindelsesobservationer. Den aftale har intet klimatopic. |
| Ved en senere enhedsopdatering | Firmware uden en dokumenteret klimakilde har brug for en kompatibel udgiver og tilsluttet sensor for at levere klima. En aktuel fysisk låseposition kræver en positionssensor og en udgiver af `laas/status`. En plaintext-konfigureret enhed skal have en gyldig TLS-konfiguration for at blive integreret. |

Der indgår ingen ændring i den versionsstyrede SmartLocker V3-kilde i denne feature. Følg de separate trin og den fysiske tjekliste før en eventuel produktionsgodkendelse. [Azure-staging](AZURE_STAGED_ROLLOUT.md) · [Pi-opdatering til Rinus](Pi_UPDATE_RINUS.md) · [Fysisk tjekliste](MQTT-firmware.md#fysisk-accept-med-installeret-firmware)

## Testresultater

| Verifikation | Resultat |
| --- | --- |
| Vitest mod isoleret PostgreSQL 17 med runtime-rolle | 87 tests bestået. Heraf en samdriftsprøve for RFID-registrering og klimaalarm med adskilte tokens. Dækker blandt andet afviste klimaværdier, skabsbinding, idempotens, forsinket sensortid, forbindelsesfrister, hysterese, audit og retention. |
| Migrationer | Ny database, gentagelse og opgradering fra 0004_esp32 med eksisterende testskab og klimahistorik bestået. Isoleret PostgreSQL-backup og restore bevarede migrationsjournal, klimaobservationer og RFID-kvitteringer. Drizzle-metadata valideret. |
| Python | Pi local-api 87 tests, Arduino-simulator 17 tests og kameratjeneste 38 tests bestået. |
| Lokal kæde med syntetisk afsender | Mosquitto 2.0.18 med TLS, samme certifikater og login for `locker-01`, snæver skabs-ACL, direkte levering af retain-publicering og afvisning af retained genafspilning og forkerte identiteter, Pi-udbakke, simuleret HTTPS-udfald med retry, idempotent gensendelse, PostgreSQL og det beskyttede API bestået. |
| Bidragyderintegration | Den nyere RFID-gren `feature/rfid-enrollment-backend` ved `6a4fd1b` indgår i PR #84. RFID-SQL er bevaret i `0006_rfid_station` med et nyt Drizzle-snapshot. 0000–0005 er bevaret. Kørsel mod en separat RFID-0004-linje afvises af migrationskontrollen. |
| Playwright mod isoleret PostgreSQL 17 | 9 tests bestået. Dækker rollegrænser, dashboard med og uden data, automatisk opdatering, historik, ændring af grænser, pause i skjult fane, midlertidigt udfald og genetablering. |
| Sikkerheds- og regressionsprøve | Produceret HTTP-app bestod kontroller af CSP/nonce, sessioner, roller og RFID-stationstokens. En isoleret database med allerede anvendt RFID-0004 blev afvist før DDL. |
| Webbuild og drift | Typecheck, ESLint, produktionsbuild med Turbopack, build af ops, Docker-image og Compose-konfigurationskontrol bestået. Runtime-image kontrolleret som non-root med skrivebeskyttet rodfilsystem og uden capabilities i den lokale prøve. |

## Samlet vurdering

**CONDITIONAL PASS.** Den automatiserede verifikation dækker både de enkelte komponenter og hele den lokale kæde med syntetisk MQTT-afsender. Fysisk DHT22, Raspberry Pi, ESP32, låge og låsepositionssensor samt trafik til Azure afventer en aftalt integrationsprøve. Gruppen skal især verificere kilden til fysisk låseposition, før den status kan vises med en faktisk måling.

Arbejdet ligger på `feature/cabinet-monitoring`, baseret på `fix/pi-esp32-mqtt` ved `cd388a7`. Produktionsmiljø og `main` var uden for ændringsarbejdet.
