# AI-træning: billeder fra skabets kamera

Denne funktion indsamler ét stillbillede ad gangen. Den hverken træner en model på Azure/Pi, streamer video eller sender oplåsningskommandoer. Skabets afleveringskontrol benytter fortsat sit eksisterende MQTT-flow. Administratoren kan tage et træningsfoto uanset skabets fase, lågens stilling, recovery, afventende adgang eller manglende ESP32-status. Kameraets normale MQTT-kø har forrang. Træning venter kort på en igangværende kontrol inden for jobbets frist og kan melde kameraet optaget, hvis en kontrol står i kø ved optagelsen. Træningsbilleder genbruger den aktive kamerastream og fokus, og netværksarbejde blokerer ikke kamerakøen. En allerede påbegyndt fysisk still-optagelse kan ikke afbrydes; mål derfor forsinkelsen ved samtidig adgang på den installerede Pi før brug i drift.

## Aktivér efter review i testmiljø

1. Tag backup af PostgreSQL, kontrollér migrationshistorikken og kør ejer-migrationen med den eksisterende ops-profil. Den tilføjer to tabeller; tidligere migrationer ændres ikke. Rollback af web-image behøver ikke slette tabeller eller billeder.
2. Sæt `CABINET_TRAINING=1` for webservicen, og genskab webcontaineren. Standard er slået fra. Caddy, SSH og firewall ændres ikke. Ved særskilt release-compose skal miljøvariablen også overføres til webservicen.
3. Udrul den samme gennemgåede kildeversion til kameratjenesten på Pi'en. Bevar Wi-Fi, certifikater, MQTT-ACL og installeret firmware. Brug samme centrale HTTPS-endpoint og skabstoken som gatewayen. Læs tokenfilen med systemd, ikke ved at kopiere dens indhold til terminalen eller Git. Eksisterende fælles Pi-konfiguration skal have `CENTRAL_API_URL`; hvis der bruges egen CA, sæt `CENTRAL_API_CA_CERT` som for gatewayen.
4. På Pi'en kan opt-in konfigureres med `sudo systemctl edit udlaansskab-kamera.service`:
   ```ini
   [Service]
   Environment=CAMERA_TRAINING=1
   EnvironmentFile=/etc/udlaansskab/central-api.env
   ```
   Genstart kun kameratjenesten, når ingen bruger skabet: `sudo systemctl restart udlaansskab-kamera.service`. Kontrollér, at den normale kamera-/afleveringsfunktion stadig er klar. Fjern dette drop-in og genstart for at stoppe polling; slå også Azure-flaget fra, hvis UI og API skal deaktiveres. Brug ikke `systemctl revert`, hvis der ligger andre drop-ins.
5. Ingen billedmapper eller yderligere mounts kræves på Azure. Af hensyn til atomisk lagring og enkel backup ligger de begrænsede JPEG-bytes og metadata sammen i det eksisterende private PostgreSQL-volume. Backup/restore af databasen omfatter derfor også træningsbilleder. Beskyt backupfiler og vær opmærksom på, at slettede billeder kan findes i ældre backups indtil deres retention udløber.

## Indsaml og eksportér

- Åbn **Administration → Skabe → AI-træning**. Vælg et skab med konfigureret Pi-token. Brug en AI-klasse pr. session, fx `usb_stik` eller `tom`. Brug samme klassenavn som i kameratildelingen og modellen, hvis datasættet skal bruges til afleveringskontrol.
- Placér kun relevant udstyr, hold personer og uvedkommende materiale ude af billedet, og vælg **Tag træningsfoto**. Lågen må stå åben. Hvis billederne skal bruges til afleveringskontrol, så brug repræsentativ belysning. Kontrollér preview; **Gem**, **Tag om** eller **Slet**. Afslut sessionen, når billederne er kvalitetssikrede. Du kan vælge en tidligere session og slette gemte billeder fra den.
- Start en **ny session ved en faktisk ny opsætning** (placering, lys, eksemplar eller separat optagetid). Næsten ens billeder får ikke lov at krydse splits via samme session, men samme scene i to kunstigt opdelte sessioner kan stadig give lækage. Hav mindst tre uafhængige, afsluttede sessioner med billeder af `tom` og hver ønsket klasse. Saml helst flere, så test ikke afhænger af en enkelt scene.
- **Hent gemte billeder som ZIP** virker efter det første gemte foto, også i en åben session. Den indeholder `billeder/<klasse>/<session>/<foto>.jpg` og et manifest, men intet trænings-/testsplit. Brug den til billedkontrol eller manuel klargøring.
- **Hent datasæt som ZIP** indeholder `dataset/train/<klasse>/*.jpg`, `dataset/val/<klasse>/*.jpg`, `dataset/test/<klasse>/*.jpg` og et JSON-manifest med session og tidspunkt. Fordelingen er reproducerbar for et uændret datasæt og grupperes pr. klasse og hele sessioner. Hver klasse har mindst én session i hvert holdout; omtrent 70/15/15 ved større datasæt. Nye eller slettede sessioner kan ændre fordelingen; behold det konkrete evaluerings-ZIP uden for Git, så resultatet kan gentages.
- Gemte fotos beholdes, indtil de slettes. Et udløbet preview er utilgængeligt efter én time. Næste træningsmutation frigiver dets billedbytes. Fejlede eller slettede optagelsesrækker ryddes efter syv dage ved næste mutation. Slet eventuelt eksporten lokalt, når den ikke længere bruges.

## Træn på laptop og kopiér modellen til test-Pi

Pak ZIP ud på egen computer, og kør i Python-venv fra `raspberry_pi/`:

```sh
python -m pip install -r requirements-train.txt
python -m scripts.train_model --dataset /sti/til/udpakket/dataset --check-dataset
python -m scripts.train_model --dataset /sti/til/udpakket/dataset --out models-kandidat
```

Datasættjekket bruger samme TensorFlow-loader som træningen, men bygger eller træner ingen model. Træn på laptop, gennemgå testnøjagtighed og konfusionsmatrix, og behold tidligere model og labels på Pi. Overfør kun den gennemgåede `udlaan_model.tflite` og den matchende `labels.txt` til Pi via jeres eksisterende sikre kanal. Sæt model og labels i den eksisterende kamerakonfiguration sammen, genstart tjenesten og test en korrekt genstand, forkert genstand og tomt skab før ibrugtagning. Gendan det tidligere sæt og genstart, hvis adfærd eller labels afviger. Commit ikke billeder, dataset-ZIP, lokale secrets eller modeloutput fra indsamlingen.

## Kontrakt og fejl

- Pi-kameraet poller `GET /api/pi/ai-traening` over samme HTTPS-origin og med skabets eksisterende bearer-token. `204` betyder intet job. `200` kan eksempelvis returnere `{"id":"0193ba34-cd5d-4559-98d9-fa4f95406da7","expiresAt":"2026-12-08T10:00:30.000Z"}`. Jobbet udløber efter 30 sekunder. Tokenet afgør skabet; firmware og labels modtager ikke job.
- `POST /api/pi/ai-traening?id=<job-id>` bruger `Content-Type: image/jpeg` og `X-Captured-At` med et UTC-tidsstempel. Ukodede JPEG-bytes sendes over HTTPS; der sendes ikke billeder over MQTT. Ved optagelsesfejl kan Pi sende `{"error":"camera"}` eller `{"error":"busy"}` som JSON. `204` kvitterer, også ved gensendelse af identiske bytes. Pi genbruger samme bytes ved midlertidigt netværkssvigt og stopper ved frist eller permanent fejl. Genstart af kameraet kan efterlade optagelsen til udløb eller medføre en ny optagelse af et stadig gyldigt job, men serveren kan kun gemme ét billede pr. ID.
- `401` er ugyldigt Pi-token, `404` ukendt job/andet skab eller deaktiveret funktion, `409` afsluttet eller udløbet job, `413` for stor krop, `415` forkert format, `422` ugyldigt JPEG/tid, `429` midlertidig grænse og `507` fuld billedkvote. Maks. 1 MiB og 2 millioner pixels pr. foto; Azure dekoder og genkoder JPEG uden indlejrede metadata. Kvoten er samlet 64 MiB rå JPEG-data; reservér ekstra plads til tabeller, transaktionslog og backups.
- Preview og ZIP går gennem private administrator-endpoints med `no-store`. Ingen offentlig filsti. Admin-mutationer kræver forventet origin. Billeder fra afleveringskontrol forbliver adskilt og bliver ikke automatisk til træningsdata.

## Verificér på stedet før brug

Brug et testskab. Lad Rinus verificere ét billede af `tom` og ét billede af en genstand, afprøve utilgængeligt kamera og bekræfte, at træningsfoto virker ved åben låge og uden frisk ESP32-status, og at normal afleveringskontrol går forud ved samtidig brug. Kontrollér også billedskarphed med anvendt fokus, og mål kameraforsinkelse ved samtidighed. Gem dato og de kørende Azure-/Pi-revisioner. En simuleret kamera-upload er ikke en fysisk kameratest.
