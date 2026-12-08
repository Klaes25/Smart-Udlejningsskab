# Sikkerhedsgrundlag

**24. november 2026**

Iteration 2 erstatter den åbne demo med et lukket administrationsområde. Se [projektstatus](PROJECT_CONTEXT.md) for aktuelle testresultater og [auditen](SECURITY_AUDIT_2026-11-19.md) for den historiske baseline.

## Implementerede kontroller

Better Auth håndterer adgangskodehash og databasebaserede sessionscookies. Sessionen udløber efter otte timer. Cookies er HttpOnly og SameSite=Lax. Secure bruges med HTTPS, og HTTP tillades kun med en konfigureret loopback-origin. Der er en origin-kontrol på login, logout samt bruger- og udstyrsmutationer. Auth-ruten accepterer kun login og logout. Login deler en proceslokal rate-limit pr. sti. Auth læser ingen videresendte klient-IP-headere. Før ekstern drift skal rate limiting, HTTPS-proxyens tillidsgrænser, MFA og kontogendannelse vurderes.

Hver administrativ side og Server Action verificerer sessionsidentitet og administratorrolle. Brugerområdets udlån filtreres på sessionens bruger-ID. Private svar køres dynamisk og bruger privat cachepolitik. Udstyrsmutation og auditpost committes samlet. Auditloggen indeholder aktør-ID, hændelsestype, mål-ID og tidspunkt. Den omfatter udstyrsændringer og oprettelse, redigering, aktivering og deaktivering af brugere. Brugerhændelser gemmer aktør-ID, mål-ID og handling uden adgangskode, token eller profilfelter. Login- og hardwareaudit afventer særskilt design.

Brugeradministration kontrollerer origin, aktuel administratorsession og administratorens aktive status inden skrivning. Zod afgrænser brugerinput, og PostgreSQL håndhæver unik normaliseret e-mail og begrænser runtime til de nødvendige felter. Better Auth hasher den adgangskode, som en administrator udleverer fortroligt til låneren. Deaktivering afslutter eksisterende sessioner og blokerer nye. Statusændring, audit og sessionssletning committes samlet. Kontrol af sidste aktive administrator er serialiseret med andre kontomutationer. Offentlig selvregistrering er fortsat lukket.

Adgangskoder til administratorer og lånere kan være 3–128 tegn. Korte koder er lettere at gætte. Loopback-binding og begrænsning af loginforsøg reducerer eksponeringen.

Databaseporten publiceres ikke. Webprocessen bruger en afgrænset rolle. Ejercredentials findes i database- og driftscontainerens miljø, mens sessionssecreten findes i webcontainerens. Første administrator oprettes ved en manuel driftskommando med adgangskoden via standard input. Se [databasevejledningen](DATABASE.md) for grants og drift.

## Mål og design

Beskyt skolens udstyr, personer, bruger- og udlånsdata, enhedsidentiteter og hændelsesloggens integritet. Begræns rettigheder, valider data ved alle tillidsgrænser og brug flere uafhængige kontrolpunkter. Afvis sikkerhedskritiske handlinger ved ukendt identitet, manglende rettigheder eller usikker systemtilstand.

## Identitet, data og audit

Webappen bruger Better Auth til brugeridentitet. Vælg særskilte tjeneste- og enhedsidentiteter til forbindelserne mellem central API, Pi og ESP32. Afklar MFA for administratorer. Serveren skal kontrollere rolle, ejerskab og konkret handling. Afled brugeridentitet fra en verificeret session. Ved cookie-sessioner skal sikre attributter, sessionsudløb og CSRF-beskyttelse gennemgås. Validér typer, længder og tilladte værdier og brug parametriserede databasekald. Send kun nødvendige felter. Brug passende sikkerhedsheaders og undgå delte caches og offentlige statiske builds for personlige eller administrative svar.

Fastlæg formål, adgang, opbevaring og sletning for persondata og backups med skolen. Kamera kræver særskilt stillingtagen til formål og dataminimering. Registrér sikkerhedshændelser med tid, aktør eller enhed, mål, resultat og korrelations-ID. Begræns logadgang og beskyt integritet. Credentials, komplette tokens og unødvendige persondata hører ikke hjemme i loggen.

## Netværk, secrets og enheder

Brug HTTPS eksternt og godkendt, krypteret kommunikation mellem Azure og Pi med verificerbare tjenesteidentiteter. Hold skoleklienter, administration og skabets enheder i adskilte tillidszoner. Planlæg en afgrænset Azure–Pi-forbindelse med mindst mulig indgående eksponering. Begræns MQTT til enhedsnettet, med individuelle klientidentiteter og topic-ACL'er.

Status 8. december 2026: Enhedsnettet er en telefons hotspot, som Pi og ESP32 deler. Pi'ens firewall tillader MQTT over TLS og NTP fra alle enheder på `wlan0`, fordi hotspottets adresser skifter. Andre enheder på hotspottet er derfor ikke adskilt fra skabets enheder. Beskyttelsen er TLS, eget MQTT-login pr. klient og topic-ACL. Et fast skabsnet med Pi'en som access point er videre arbejde. [Skabets net lige nu](../infra/raspberry-pi/README.md#skabets-net-lige-nu-telefonens-hotspot-og-mdns)

Tilfør secrets ved kørsel gennem en godkendt secret-tjeneste eller beskyttet konfiguration. Hold dem ude af Git, browserpakker og containerlag. Planlæg rotation, tilbagekaldelse og adgang pr. miljø og pr. enhed. Patch Pi, begræns SSH og tjenestebrugere, og planlæg afprøvet backup og gendannelse. Vurder verificerede firmwareopdateringer, sikker opstart og beskyttelse af ESP32-nøglemateriale i hardwarevalget.

Ved den første telemetriprøve skal modtageren kontrollere, at afsenderen må rapportere for det angivne skab. Bevar måletiden ved videresendelse og vis, når en observation er forældet. Hold brugeroplysninger og sessionscookies ude af MQTT-beskeder. [Fælles prøve](PROJECT_CONTEXT.md#første-fælles-prøve)

## Elektronisk lås

Kun en autoriseret backend må anmode om oplåsning. Design kontrol af autoritet, kommandofriskhed, duplikater, mål og gyldighed ved modtageren, inklusive efter genstart. Afvis retained beskeder til oplåsning. Registrér alle forsøg og skeln mellem kommandosvar og fysisk bekræftelse. Dokumentér tilstand ved fejl, opstart, strømsvigt og forbindelsestab. Godkend nødadgang og personsikkerhed med hardwaregruppen, før fysisk styring afprøves.

## Byggekæde og sikkerhedstest

Brug låsefil, `npm ci`, vedligeholdte baseimages og målrettede opdateringer. Gennemgå både direkte og transitive advisories samt OS-pakker og runtime før drift. Kør produktionscontainer som non-root med afgrænsede capabilities, porte og skriverettigheder. Monter aldrig Docker-socketen i appen. Genbyg og scan images ved sikkerhedsopdateringer.

Kør kodegennemgang, npm audit, typecheck, lint, enheds- og relevante integrationstests. Verificér HTTP-headers og bindings i et kontrolleret miljø. Ved fremtidige funktioner skal positive og negative tests dække roller, ejerskab, ugyldigt input, CSRF hvor relevant, private caches, enhedsidentitet og fejltilstande ved replay, genstart og netværkstab. Dokumentér testgrænser. Brug [OWASP ASVS](https://asvs.owasp.org/) og [OWASP Top 10](https://owasp.org/www-project-top-ten/) som referencer.

## Håndtering af sårbarheder

1. Rapportér fund fortroligt til projektgruppen. Del reproduktionsbeskrivelse og påvirkede versioner uden følsomme værdier.
2. Vurdér omfang, berørte miljøer og risiko. Begræns adgang eller stop den berørte funktion ved behov. Ved lækkede credentials skal ejeren tilbagekalde eller rotere dem og gennemgå mulig brug.
3. Ret med en målrettet ændring og verificér den med regressionskontrol. Genbyg berørte images.
4. Dokumentér konsekvens, status, restrisiko og ansvar for opfølgning. Koordinér eventuel ekstern kommunikation med skolen.

## Verifikation af webgrænsen

Webappen knytter scripts til en nonce pr. request. Driften skal bevare den konfigurerede Host og den private cachepolitik. TLS-terminering og en limiter på tværs af instanser afventer en godkendt ingress. Den aktuelle rapport beskriver regressionstests, eksponeringskontrol og nødvendige godkendelser. [Sikkerhedsaudit 22. november](SECURITY_AUDIT_2026-11-22.md)


### Skabsovervågning

Det læsende `GET /api/admin/skabe` og historik kræver en aktiv administratorsession. Grænseændringer kontrollerer origin og rollen igen og låser administratorens række under den auditerede transaktion. Svarene bruger `Cache-Control: private, no-store`. Pi-modtageren kræver skabstoken og kontrollerer firmware-ID, format, måleområde og måletidsgrænser. MQTT-klienterne har skabsspecifik ACL, og ESP32 forbinder med TLS. Pi'ens SQLite-UUID for hver måling bruges gennem retries. Et heartbeat har en kort gyldighed og blandes ikke med køet historik.

Godkendte Pi-identiteter er begrænset til 240 requests pr. minut. Administratorovervågning er begrænset til 90 pr. minut pr. konto. Grænserne håndhæves pr. webproces. Et afvist Pi-kald kan gensendes via den sædvanlige retry-mekanisme. Rate limiting før autentificering hører til deploymentets ingress. Klima og alarmskift har ingen adgang til fysisk styring.

RFID-registrering kræver korrekt origin, en aktuel Better Auth-session og en
aktiv administrator. PostgreSQL bekræfter aktivstatus igen under skrivning.
Stationen har sit eget 256-bit bearer-token og kontrollerer HTTPS-certifikat
og tid før kald. Kun SHA-256-aftrykket af tokenet gemmes. Roter eller spær via
ejerforbindelsen. RFID-ruterne bruger privat cachepolitik, afgrænset JSON og
proceslokale grænser for autentificeringsforsøg og polling.

Rå UID'er indgår kun i stationens scan og den matchende kvittering over TLS.
Databasen gemmer et nøglebundet HMAC-digest. Beskyt og behold UID-nøglen ved
backup og rollback. Tilbagekaldte UID'er forbliver reserveret, indtil en aktiv
administrator frigiver dem med det serverstyrede `RFID_TEST_MODE=true`.
Testhandlingerne kræver samme origin- og sessionskontrol som øvrige
administrationshandlinger. PostgreSQL bekræfter rolle, brikstatus og ejer og
journalfører ændringen atomisk. Transaktionslås, begrænsede grants og constraints beskytter status,
idempotens og audit. En UID kan kopieres og giver ingen adgang til låsen.
[RFID-kontrakt og drift](RFID_API.md)

## Skabsadgang og gendannelse

Pi's skabstoken afgrænser styringsruten til installation og firmware-ID.
Adgang kræver verificeret, aktiv RFID-tilknytning til en aktiv låner,
frisk kabinet- og kameratilstand og en holdbar databasesession. ESP32
kontrollerer selv aktuel opstart, anmodning, låge og lokal tidsfrist før
relæpuls. Gatewayen gemmer en entydig MQTT-hændelse i SQLite og kvitterer i
styringstilstand efter cloudjournalføring. Kameraets kandidat kan kun
afslutte udlånet efter den matchende holdbare ESP32-bekræftelse. Net- og
kamerafejl giver ingen offlineadgang. Ægte låseposition kræver en separat
fysisk måling.

Afstemning kræver en aktiv administrator, korrekt origin, frisk skabstilstand
og en eksplicit fysisk vurdering. Administratorens handling auditeres,
inklusive journalposter afstemt manuelt. Den tidsbegrænsede
gendannelseskommando bruger samme boot-, sessions- og gendannelses-ID og
udløser ingen oplåsning. [Driftsvejledning](CABINET_INTEGRATION.md)
