# MQTT-aftale

SmartLocker V3 bruger `locker/<locker_id>/…`. Eksemplerne bruger firmwarens standard-ID `01`. Beskeder har `schema: 3`, `locker_id` og `boot_id`. Mosquitto håndhæver login, TLS og adgang til det enkelte skabs topics. [Opsætning af firmware og Pi](MQTT-firmware.md)

| Topic under `locker/01/` | Retning | Retained | Betydning |
| --- | --- | --- | --- |
| `status` | ESP32 → Pi | Ja | `online` er boolesk. Brokerens Last Will sender `online: false`. |
| `state` | ESP32 → Pi | Ja | `door_known` og `door_closed` beskriver lågen. `lock_ready` beskriver låsestyringens parathed. |
| `climate` | ESP32 → Pi | Ja i versionsstyret SmartLocker V3 | DHT22 med `temp_c`, `humidity_pct`, `sample_uptime_ms` og UTC-tid når den er tilgængelig. |
| `event` | ESP32 → Pi | Nej | Journalhændelse med `event_id`, `sequence` og `type`. |
| `event/ack` | Pi → ESP32 | Nej | Gentager hændelsens ID efter lokal journalføring. `stored: true`, `committed: false` og `cloud_synced: false` er en lokal kvittering. |

Firmware sender normalt med QoS 0. Last Will og Pi'ens journal-kvittering bruger QoS 1. Pi'en kvitterer igen for en identisk genudsendelse og afviser samme ID med ændrede data. En `session_confirmed` kræver et holdbart commit eller en eksplicit manuel afstemning. I styringstilstand fremgår cloud-commit af kvitteringen.

Skabsstyringens øvrige V3-topics er beskrevet nedenfor.

## Beskeder

```text
locker/01/status  {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","online":true}
locker/01/state   {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","door_known":true,"door_closed":true,"lock_ready":true}
locker/01/climate {"schema":3,"locker_id":"01","boot_id":"0123456789abcdef0123456789abcdef","temp_c":22.4,"humidity_pct":43,"sample_uptime_ms":120000,"sample_unix_s":1796464800}
```

Pi'en gemmer og videresender telemetri med de oprindelige JSON-felter. I den eksisterende HTTPS-kuvert er `emne` suffikset (`status`, `state`, `climate`), og `skab` identificerer installationens token. Journalen ligger i lokal SQLite. For lågen bruges live `state` med samme `locker_id` og `boot_id` som seneste online-status. Ugyldig schema-version, forkert skab, forkert datatype og beskeder over 4 KB afvises. Pi'en videresender den første live-måling efter ændret ESP32-status, også hvis værdien er den samme. Under stabil forbindelse videresender den en uændret live-tilstand højst én gang pr. minut. Dashboardet viser en lågemåling i op til to minutter, hvis forbindelsen fortsat er online og målingen tilhører den aktuelle opstart.

## Klima og kontakt med central API

Det eksisterende `locker/<locker_id>/climate` er den fælles kontrakt for SmartLocker V3. `udlaansskab/<skab>/…` bruges fortsat til de lokale Pi-tjenester. Klimatopicets ACL giver kun skriveadgang til skabets ene konfigurerede ESP32-konto og læseadgang til `pi-local-api`.

DHT22 publicerer ca. hvert 30. sekund ved gyldig aflæsning. Temperaturen skal være mellem −40 og 80 °C, luftfugtigheden mellem 0 og 100 %. JSON-tal skal være endelige. En sensorfejl sender ingen ny måling. Pi ignorerer retained klima og tilstand ved abonnement. Ældre firmware, der publicerer klima med retain slået til, virker fortsat for beskeder leveret direkte til et aktivt abonnement. MQTT 3.1.1 markerer kun brokerens genafspilning som retained for abonnenten.

Pi kontrollerer schema, skabs-ID, måleområde og eventuel sensortid mod modtagetiden med en tolerance på 60 sekunder. Måle-id'et afledes af skab, boot-id og tilgængelige måletidsfelter. SQLite køer observationen med denne identitet. Azure validerer igen med tokenets installation og registrerede ESP32-id. Hvis UTC-tiden mangler i ældre schema 3-beskeder, anvendes Pi'ens modtagetid. Firmwaren kan synkronisere via Pi'ens NTP. Et angivet, fejlagtigt eller for gammelt tidsstempel bliver afvist.

Pi sender ca. hvert 30. sekund et separat HTTPS-heartbeat til det eksisterende `POST /api/pi/haendelser`. Eksemplet viser formatet. Afsenderen bruger sin aktuelle UTC-tid og et nyt UUID ved hvert heartbeat.

```json
{
  "skab": "skab1",
  "haendelser": [{
    "haendelse_uuid": "6f1c0c1e-2f9b-4c55-9d43-0e5a1b2c3d4e",
    "skab": "skab1",
    "emne": "pi/heartbeat",
    "data": {},
    "modtaget_utc": "2026-12-05T10:00:00Z"
  }]
}
```

Heartbeatet har samme skabstoken og kvitteringsformat som observationerne. Det sendes med aktuel tid uafhængigt af SQLite-køen, så gamle målinger under gensendelse ikke markerer Pi som online. Central API afviser heartbeats mere end 60 sekunder fra servertiden og begrænser accepterede fremtidige tider til modtagelsestidspunktet. Pi markeres offline efter 90 sekunder uden heartbeat. ESP32 bedømmes ud fra Last Will og live `state` fra den aktuelle opstart med 120 sekunders frist. Klimamålinger markeres som forældede efter 120 sekunder. Et skab uden den relevante observation vises med ukendt status.

## Lokale tjenester og historiske observationer

Kameratjenestens eksisterende `kamera/anmodning`, `kamera/resultat`, `pi/forbindelse` og backends `backend/forbindelse` bruger fortsat `udlaansskab/<skab>/…`. Kameraet læser lågen direkte fra SmartLocker V3 og behandler en manglende eller forældet måling som ukendt. Legacy-emnet `kamera/anmodning` bevarer sine særskilte adgangsregler.

Eksisterende `laage/status`, `laas/status` og `arduino/forbindelse` bevares i historikken og modtages som live-meldinger fra det aftalte skab. Kameraet kan bruge en frisk live-lågemåling fra den ældre aftale, indtil det har konstateret en schema 3-status. Den ældre aftale angiver intet klimatopic. Låsestatus kræver en separat, frisk måling på `laas/status` fra installationens faktiske låsepositionssensor. Feltet `lock_ready` beskriver alene styringens parathed. Pi ignorerer genafspillede retained låsemålinger. Hvis sensoren gentager samme position, videresender Pi en opdatering højst én gang pr. minut. Den aktuelle låsemåling har en frist på 120 sekunder.

[Pi-tjeneste](../services/local-api/README.md) · [Simulator](../services/arduino-sim/README.md)

## Adgang, kamera og afstemning

Skabsstyring aktiveres på Pi med `CABINET_CONTROL=1`, når Azure har migration
0008, token og en udstyrstilknytning. Alene `pi-local-api` må publicere
beslutninger, kameraresultater til ESP32, commit-kvitteringer og gendannelse.
Alle nedenstående beskeder sendes uden retain. Brug den eksisterende
brokerlogin og den verificerede TLS-forbindelse til ESP32.

| Suffiks under `locker/01/` | Retning | Felter ud over `schema:3`, `locker_id`, `boot_id` |
| --- | --- | --- |
| `access/request` | ESP32 → Pi | `request_id`, kanonisk `uid`, `simulated:false`, `timeout_ms:10000` |
| `access/decision` | Pi → ESP32 | `request_id`, `granted`. Et ja har også `session_id`, `action:"loan"`/`"return"`, `gateway_ready:true`, `camera_ready:true`, `session_saved:true`, `simulated:false`. |
| `capture/request` | ESP32 → Pi | `session_id`, `capture_id`, `simulated:false`, `light_on:true`, `door_closed:true` |
| `capture/done` | Pi → ESP32 | `session_id`, `capture_id`, `ok`. Ved succes kræves `frame_saved:true`. |
| `session/result` | Pi → ESP32 | `session_id`, `capture_id`, `outcome` og `candidate_saved:true` |
| `event/ack` | Pi → ESP32 | `event_id`, `stored`, `committed`, `cloud_synced`. Bevar eventets oprindelige boot-ID. |
| `recovery/resolve` | Pi → ESP32 | `session_id` (må være tom), aktuelt `recovery_id`, `confirmed:true` |

Eksempel på en skanning med en syntetisk test-UID og et svar for samme anmodning.

```text
locker/01/access/request  {"schema":3,"locker_id":"01","boot_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","request_id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","uid":"11:22:33:44","simulated":false,"timeout_ms":10000}
locker/01/access/decision {"schema":3,"locker_id":"01","boot_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","request_id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","granted":false}
locker/01/event/ack {"schema":3,"locker_id":"01","boot_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","event_id":"cccccccccccccccccccccccccccccccc","stored":true,"committed":true,"cloud_synced":true}
```

Pi gemmer hændelsen i SQLite før kørsel mod Azure. I skabsstyringstilstand
kvitterer Pi efter en bekræftet Azure-journaltransaktion. En
`session_confirmed` kræver `committed:true` for at frigive ESP32's køhoved.
En uafklaret historisk bekræftelse vises til manuel afstemning og får først
commit-kvittering efter en auditeret beholdningsafstemning. Ved tabt net
genudsender ESP32 køhovedet. Ændret indhold for samme event-ID afvises.
Et fundet accept-resultat fra kameraet alene afslutter aldrig et udlån.

På Pi-brokeren bruger kamerabroen `udlaansskab/<skab>/kamera/skab/klar`,
`/anmodning` og `/resultat`. Klar-signalet er et frisk heartbeat fra en
initialiseret kameratjeneste med dens faktiske modelklasser. Kameratjenesten
sender det ikke, mens den tager og klassificerer et billede. Derfor kræves et
klar-signal på højst 6 sekunder, før en optagelse sendes første gang. ESP32's
gentagelser af samme `capture_id` tillader op til 12 sekunder. Anmodningen
indeholder de samme skab-, boot-, sessions- og billed-ID'er samt `expected`.
Ved udlån forventes klassen `tom`. Ved aflevering forventes den konfigurerede
udstyrsklasse. Kameraet skriver billede og resultat holdbart før det sender
`ok:true`. En fysisk, frisk lukket låge kontrolleres før og efter billedet.
Ved timeout, kamerafejl eller manglende Azure-forbindelse får ESP32 højst en
afvisning eller går til gendannelse via sine egne tidsgrænser. Ved svag
klassifikation forbliver beholdningen uafklaret indtil manuel kontrol.

Pi bruger `POST /api/pi/skabsstyring` med sit eksisterende skabstoken.
Azure binder alle beskeder til installation og firmware-ID, kontrollerer
den aktive RFID-brik og låner, og bevarer beslutning og kvittering ved
genforsøg. Pi udelader en beslutning, hvis forbindelsesgeneration,
boot-ID, anmodning eller relevant fysisk tilstand har ændret sig.
`lock_ready` er låsestyringens parathed. En separat måling kræves for at
vise den aktuelle låseposition.

[Pi-opdatering og Azure-forberedelse](CABINET_INTEGRATION.md)
