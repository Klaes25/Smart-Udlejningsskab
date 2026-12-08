# Indledende trusselsmodel

**24. november 2026**

Modellen bruger STRIDE til at vurdere spoofing (S), manipulation (T), benægtelse (R), informationslæk (I), tilgængelighedstab (D) og privilegieeskalering (E). Sandsynlighed og konsekvens er kvalitative (lav, middel, høj), vurderet før de angivne kontroller. Fremtidige rækker forudsætter, at den pågældende komponent sættes i drift, og beskriver designrisici. [Microsofts STRIDE-reference](https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats)

## Komponenter, aktiver og tillidsgrænser

| Grænse | Komponenter og data | Fase |
| --- | --- | --- |
| G1 | Browser ↔ Next.js og container på Linux. HTML, session, katalog og private udlåns- og hændelsesdata. Den installerede PWA og Android-appen (TWA) kører i Chrome og bruger samme grænse. | Nu |
| G2 | GitHub/npm/imageregistry ↔ arbejdsmappe, build og runtime. Kildekode, afhængigheder og fremtidige credentials. | Nu |
| G3 | Browser ↔ Better Auth/Next.js ↔ PostgreSQL. Session, rolle, udstyr, ejerskab, persondata og audit. Azure-transport er planlagt. | Nu og fremtid |
| G4 | Azure ↔ Raspberry Pi og lokal SQLite. Tjenesteidentitet, kommandoer, kø og telemetri. | Fremtid |
| G5 | Pi/Mosquitto ↔ ESP32. Enhedsidentiteter, MQTT-ACL, kommando og status. | Fremtid |
| G6 | ESP32 ↔ fysisk skab, lås og sensorer. Fysisk adgang, udstyr og personsikkerhed. | Fremtid |

## Scenarier og modforanstaltninger

| Fase og grænse | STRIDE og scenarie | Sandsynlighed | Konsekvens | Modforanstaltning |
| --- | --- | --- | --- | --- |
| Nu · G1/G3 | I/E. Direkte adgang til administrationen uden en gyldig administratorsession. | Høj ved netadgang | Høj | Kontrollér rollen på hver administrationsside og mutation. Behold loopback som standard. |
| Nu · G1 | D. Høj trafik gør webappen utilgængelig. | Lav ved loopback | Lav | Begræns adgang og vurder rate- og ressourcegrænser ved delt drift. |
| Nu · G2 | T/I. Kompromitteret afhængighed eller lokal konfiguration kommer med i buildet. | Middel | Høj | Låsefil, gennemgang af advisories, afgrænset buildkontekst og adskilt secret management. |
| Nu · G1/G3 | S/E. En kort adgangskode gættes og giver adgang med kontoens rolle. | Høj ved korte koder | Høj for administratorer | Brug lange, unikke adgangskoder. Loopback-binding begrænser adgangen, og login er begrænset til fem forsøg pr. minut pr. proces. |
| Nu og fremtid · G3 | S/E. Kompromitteret konto eller stjålet session misbruger rettigheder. | Middel | Høj | Etableret identitet, MFA for administratorer, tilbagekaldelse og serverkontrol pr. handling. |
| Nu og fremtid · G3 | T/E/I. Manipuleret API-request tilgår en anden brugers udlån eller fremtvinger handling. | Høj | Høj | Skemavalidering, ejerskabskontrol, deny-by-default og negative tests. |
| Nu og fremtid · G3 | I/E. Eksponeret administration eller delt cache lækker private oplysninger. | Middel | Høj | Autorisation pr. request, isoleret cache og kontrolleret adgang. |
| Nu · G1/G3 | E/T. Manipuleret brugerformular eller samtidigt statusskift giver uautoriseret adgang eller fjerner den sidste aktive administrator. | Middel | Høj | Session, rolle og origin kontrolleres server-side. Kolonnegrants forhindrer rolleskrivning. Sidste aktive administrator kontrolleres under transaktionslås. |
| Nu · G1/G3 | E. En gammel session eller et samtidigt login giver adgang efter deaktivering. | Middel | Høj | Status og sessionssletning committes sammen. Auth afviser inaktive konti, og indsættelse af session låser og kontrollerer brugerrækken. |
| Fremtid · G2/G4/G5 | I/S. Stjålne credentials fører til efterligning af tjeneste eller enhed. | Middel | Høj | Unikke identiteter, sikker opbevaring, afgrænsede rettigheder og rotation. |
| Nu og fremtid · G4 | T/D. Usikker Azure–Pi-forbindelse tillader manipulation eller bliver utilgængelig. | Middel | Høj | Krypteret, autentificeret kanal, afgrænsede net og sikker timeout. 28. november: webappens modtager kræver et bearer-token pr. skab (kun SHA-256 gemmes), binder hændelser til tokenets skab, validerer hvert emne mod MQTT-aftalen og begrænser krop og antal. Pi'en gensender ved alle svar uden 200. Afprøvet lokalt over HTTP på loopback, ikke over HTTPS eller i Azure. Rate limiting mangler. [Modtager](../services/local-api/README.md#modtager-i-webappen) |
| Fremtid · G5 | S/E. Spoofet MQTT-klient anmoder om oplåsning. | Middel | Høj | Transportbeskyttelse, autentificering, topic-ACL og selvstændig kontrol af kommandoautoritet. Brokerdesign 26. november: TLS på 8883 for enheder, loopback for Pi-tjenester, login pr. klient og deny-by-default ACL, hvor ingen klient endnu må skrive `laas/kommando`. Afprøvet med testbroker og simulation, ikke på Pi eller ESP32. [Opsætning](../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls) |
| Fremtid · G4/G5 | T/E. Gammel, gentagen eller retained kommando udløser oplåsning. | Middel | Høj | Integritets- og friskhedskontrol, afvis retention og dubletter, også ved genstart. |
| Fremtid · G4/G5 | S/T. En observation tilskrives det forkerte skab, eller en forsinket observation vises som aktuel efter genforbindelse. | Middel | Høj hvis status bruges ved fysisk adgang | Kontrollér koblingen mellem klient og skab. Bevar hændelses-ID og måletid, håndtér dubletter og vis forældet status. [Planlagt prøve](PROJECT_CONTEXT.md#første-fælles-prøve) |
| Fremtid · G4–G6 | T/E. Kompromitteret Pi eller ESP32 omgår kommandovejen eller ændrer telemetri. | Middel | Høj | Segmentering, afgrænsede enhedsrettigheder, sikrede opdateringer og fysisk beskyttelse. |
| Nu og fremtid · G3–G6 | R. Oplåsningsforsøg kan ikke henføres til aktør eller enhed. | Middel | Høj | Beskyttet auditlog med korrelations-ID og fysisk bekræftelse. |
| Nu · G5 | S/D. En anden enhed på telefonens hotspot forsøger at logge ind på MQTT, udgiver sig for `udlaansskab-pi.local` via mDNS, eller hotspottet forsvinder og afbryder ESP32 og Pi. | Middel | Middel | TLS med skabets egen CA afviser en falsk broker. Eget login pr. klient og topic-ACL på 8883. Del kun hotspot-passwordet i gruppen. Fast skabsnet med Pi'en som access point er videre arbejde (8. december 2026). |
| Fremtid · G4–G6 | D/T. Strøm- eller netværksnedbrud, gamle køelementer eller fejltilstand medfører uønsket oplåsning eller manglende nødadgang. | Middel | Høj | Ingen automatisk oplåsning ved kommunikationsfejl. Afprøv sikker tilstand og fysisk nødadgang. |

Inden hardware tilsluttes, skal gruppen fastlægge ansvar og test for hver kritisk grænse og gennemgå modellen ved ændringer i adgang, transport og låsestyring.


### Tilføjelse for kabinetovervågning

- Replay af retained sensortelemetri og gamle HTTPS-heartbeats håndteres med retained-filtrering, separate tidsfrister og UUID-idempotens.
- Forfalsket identitet og fejlformede værdier håndteres med TLS, MQTT-ACL, afgrænset Pi-token, firmware-ID og validering i begge modtagere.
- Uautoriserede grænseændringer håndteres med origin- og rollecheck. Aktør og ændring journalføres atomisk. Målinger kan alene skifte en informativ alarmtilstand.
- Høj belastning begrænses med maksimal requeststørrelse, indeksopslag, afgrænsede historikintervaller og proceslokal rate limiting for godkendte identiteter. Infrastrukturens limiter dækker den eksterne tillidsgrænse.

## RFID-registreringsstation

| STRIDE og scenarie | Kontrol | Restrisiko |
| --- | --- | --- |
| S/E. En station foregiver at være en anden station. | Unikke, roterbare stationstokens og kontrol af sessionsejer. Scope holdes adskilt fra Pi og browser. | Et stjålet token kan bruges på stationens egne jobs, indtil det spærres. |
| T/R. Samtidige scans, genafspilning eller tabt svar ændrer tilknytning eller audit. | Primærnøgle på scan-ID, immutabel kvittering og atomisk transaktion for brik, session, resultat og audit. | Restore fra før commit kan miste en kvittering, stationen allerede kender. |
| I. Logs, database eller polling afslører UID, credentials eller lånerdata. | Generisk label, HMAC-digest, SHA-256-tokenhash, TLS og private svar. Audit bruger ID'er frem for UID og credentials. | Fysisk adgang til stationen kan afsløre lokal konfiguration eller NVS. |
| D. Station, serverur eller backend er midlertidigt utilgængelig. | Pollinggrænser, NTP, 60-sekunders vindue og genforsøg med samme NVS-record. | Én proces kan ramme sin delte grænse. Drift med flere instanser kræver en samlet ingressgrænse. |
| E. En kopieret UID bruges som identitet. | Registrering er godkendt af en administrator. En UID har højst én samtidig reservation og giver ingen autoritet til at åbne skabet. | En UID kan kopieres fysisk, også når dens databasepost er unik. |
| T/E. En tilbagekaldt brik aktiveres eller frigives uden tilladelse. | Testtilstand er slået fra som standard. Serveren kontrollerer origin og administratorsession, og PostgreSQL kontrollerer aktiv administrator, ejer og brikstatus under den fælles lås. Ændringer journalføres sammen med brikken. | En aktiv administrator i et miljø med testtilstand kan bevidst frigive en tilbagekaldt brik til en ny ejer. |

[API-kontrakt og fysisk test](RFID_API.md)

## SmartLocker V3-styring

| Scenarie | Kontrol og grænse |
| --- | --- |
| Gammel eller forfalsket adgangsbeslutning | MQTT bruger TLS og separate login. Kun gatewaykontoen har skriveret til beslutninger. ESP32 matcher anmodning, opstart og tidsfrist før fysisk puls. |
| Samtidige scans, retransmission eller Internetudfald | SQLite bevarer eventet. PostgreSQL serialiserer sessioner og udstyr, og kvitterer et identisk event med det gemte resultat. Begge ender afviser genbrug af ID med ændret indhold. |
| Uklart billede, åben låge eller defekt sensor | Kamera og ESP32 bruger det aktuelle billed-ID og lågemåling. Central API registrerer først udlånet efter gyldig bekræftelse. Manuelt konstateret fysisk beholdning kan afstemmes af en administrator. |
| Unødig adgang til bruger eller billeder | Azure gemmer ingen rå UID eller billeder i journalen. Billedfiler bliver på Pi. MQTT/SQLite på enhedsnettet behandler UID og kræver afgrænset lokal adgang. |
| Fejlbetjening under recovery | Administrator ser live tilstand og journal, attesterer fysisk kontrol, og får en auditeret kommando afgrænset til det aktuelle skab og gendannelsesforsøg. |

## Træningsbilleder

| Scenarie | Kontrol og grænse |
| --- | --- |
| Browser, låner eller andet skab prøver at læse, ændre eller uploade billeder | Administration kræver aktiv adminsession, mutationer kontrollerer origin, og Pi-token afgrænser et kortlivet job til det konkrete skab. Billedsvar er private og uden cache. |
| Fejlfortolket billede eller overforbrug af lager | Kun fuldt dekodet, genkodet JPEG uden metadata accepteres. Byte-, pixel-, request- og lagergrænser gælder. PostgreSQL-backup kan bevare ældre billeder. |
| Træning forsinker normal adgang | Separat jobkø, laveste prioritet ved kameraadgang og HTTPS uden for kameratråden. Administratoren skal holde personer og uvedkommende materiale ude af billedet; træningsfoto kræver ikke lukket låge. En allerede igangsat fysisk still-optagelse kan ikke afbrydes og skal tidsmåles på målplatformen. |
| Evalueringen får næsten ens billeder fra samme optagelse | Hele optagelsessessioner fordeles samlet, og eksporten har et manifest. Gruppen skal selv gøre sessionerne fysisk uafhængige. |
