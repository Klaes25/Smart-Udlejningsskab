# RFID-registreringsstation V3 — direkte til Azure via HTTPS

Denne station består af **den ekstra ESP32 og en RC522-læser**. Administratoren vælger en bruger i webinterfacet, og stationen henter den afventende registreringsopgave fra jeres backend. Den læser nøglebrikkens eksisterende UID og sender det over Wi-Fi/HTTPS.

**Der kræves ingen Python-bro eller tændt PC under drift.** USB bruges til upload, strøm og eventuel Serial Monitor til fejlsøgning. Stationen skriver ikke nye UID'er, kortnøgler eller brugerdata på brikken og styrer ikke skabets lås.

Firmware er leveret som kode. I skal selv have backend-endpoints, token, Wi-Fi og TLS-certifikat på plads; der er ikke deployet en Azure-server eller oprettet en database med denne pakke. Se [API-kontrakten](../../../docs/RFID_API.md).

## Tilslutninger

Denne pinplan gælder den almindelige ESP32-WROOM/DevKit. Hvis I har en anden ESP32-variant, skal pinplan og boardvalg tilpasses.

| RC522 | ESP32 | Forklaring |
| --- | --- | --- |
| 3.3V | 3V3 | RC522 forsynes med 3,3 V. |
| GND | GND | Fælles stel. |
| SDA / SS | GPIO 21 | SPI-chip-select; SDA betyder ikke I²C i denne forbindelse. |
| SCK | GPIO 18 | SPI-clock. |
| MOSI | GPIO 23 | Data fra ESP32 til læser. |
| MISO | GPIO 19 | Data fra læser til ESP32. |
| RST | GPIO 27 | Reset. |
| IRQ | Ikke forbundet | Bruges ikke. |

Tilslut kun stationens RFID-læser her. Den har ikke relæ, lås, DHT22, magnetkontakt eller lysstyring.

## Klargør Arduino IDE

1. Åbn `RFID_Station_V3.ino` i mappen `firmware/esp32/RFID_Station_V3`.
2. Behold `.ino`, `.h` og `.cpp` i samme mappe.
3. Installér **esp32 by Espressif Systems**, **MFRC522** og **ArduinoJson** i Boards/Library Manager.
4. Vælg jeres board og USB-port. Den leverede målkonfiguration er `ESP32 Dev Module` / `esp32:esp32:esp32`.
5. Kopiér `Secrets.example.h` til **`Secrets.h`**, og udfyld værdierne nedenfor.
6. Upload. Hvis I vil følge forløbet under udvikling, bruges Serial Monitor ved **115200 baud**.

Versionerne anvendt til denne kode er ESP32 core **3.3.13**, MFRC522 **1.4.12** og ArduinoJson **7.4.3**. Se pakkens samlede testresultater for den faktiske kompilering og afgrænsningen af testene.

## Udfyld `Secrets.h`

| Indstilling | Jeres værdi |
| --- | --- |
| `WIFI_SSID`, `WIFI_PASSWORD` | Et Wi-Fi-netværk, som den almindelige ESP32 kan anvende. |
| `API_BASE` | HTTPS-base for jeres backend, fx `https://jeres-app.azurewebsites.net/api`. Ingen afsluttende `/`. |
| `STATION_TOKEN` | Et token med begrænsede rettigheder til netop stationen. Ikke et admin-token eller en Azure-/databasehemmelighed. |
| `API_ROOT_CA` | Den fulde PEM-root-CA, der validerer jeres API's faktiske certifikatkæde. |
| `NTP_SERVER_1`, `NTP_SERVER_2` | Tidsservere, som jeres netværk kan nå. De to eksempeladresser kan ændres efter behov. |

Stations-ID står i `Config.h` og er som standard **`enroller-01`**. Backendens job, token-rettigheder og stationens ID skal passe sammen.

Tom CA og tydelige eksempelværdier afvises ved opstart. HTTPS aktiveres først, når ESP32'en har fået tid via NTP i denne opstart. Programmet validerer servercertifikatet og følger ikke redirects. Der findes ikke en indstilling, som slår TLS-kontrol fra.

Gem ikke `Secrets.h` i Git. Tokenet ligger i firmware og kan ikke betragtes som sikkert imod en person med fuld fysisk adgang til ESP32'en; brug begrænsede rettigheder og mulighed for rotation. Der konfigureres ikke automatisk secure boot eller flashkryptering i denne prototype.

Backendens dokumentation beskriver stationsprovisionering, aktiv
Azure-origin, kvitteringer og den fælles fysiske prøve.
[RFID API og drift](../../../docs/RFID_API.md)

## Daglig brug

1. Administrator vælger/opretter brugeren i dashboardet og trykker **Tilknyt nøglebrik**, vælger station og starter registreringen.
2. Backend opretter en kort session, som binder bruger og station sammen.
3. Stationen henter normalt afventende jobs med cirka 2 sekunders interval, når den er ledig og online.
4. Fjern alle brikker fra læseren, og vis derefter én brik. En brik, der allerede ligger på læseren, accepteres først, efter den er fjernet og vist igen.
5. Stationen gemmer scanningen lokalt og sender den til backend.
6. **“Tilknyttet” må først vises, når backend har gemt registreringen og bekræftet det rigtige scan-ID.**

Dashboardet skal vise den valgte bruger, at man først skal fjerne brikken, og resultatet af registreringen. Stationen har ingen skærm/ekstra status-LED i denne version; de detaljerede prompts kan ses i Serial Monitor under udvikling. Hold brikken væk, mens sessionen oprettes, og vis den efter stationens jobpolling. Hvis den ikke læses, fjern den kort og vis den igen.

Et job må højst have 60 sekunders resterende levetid. Stationen bruger både serverens absolutte udløbstid og sin egen monotone timer. Et tilbagespring i uret må derfor ikke forlænge et registreringsvindue ubegrænset. Backend skal kontrollere udløbstid og annullering igen, når POST modtages.

## Hvad sker der ved forbindelsesbrud?

Før første HTTPS-POST gemmes hele scanningen i **Preferences/NVS** som ét record. Det indeholder station, session, UID og et tilfældigt 32-tegns event-ID. Gemningen kontrolleres, før der sendes noget.

| Situation | Stationens adfærd |
| --- | --- |
| Wi-Fi mangler før et job er hentet | Ingen ny registrering startes. |
| POST får timeout, afbrudt svar eller HTTP 5xx | Samme record bevares og genforsøges med samme ID og payload. |
| Strømmen går efter lokal gemning | Efter genstart sendes det gemte event igen, når Wi-Fi, tid og TLS er klar. |
| Backend har gemt, men kvitteringen går tabt | Backend skal returnere den oprindelige kvittering ved gentagelse; ikke lave en ny tilknytning. |
| Generisk HTTP 401/403/409/410 eller anden permanent API-fejl | Recordet bevares som **pauset**. Ingen nye brikker accepteres. |
| Matchende, endelig negativ kvittering med HTTP 409/410 | Registreringen markeres afvist; stationen kan modtage næste job. |
| NVS er korrupt eller en skrivning ikke kan bekræftes | Stationen stopper nye scanninger/HTTP og kræver fejlafklaring. Den sletter ikke data automatisk. |

Genforsøg får stigende ventetid op til 30 sekunder. En gemt scanning må gerne gensendes efter sessionens oprindelige udløbstid: backend skal først undersøge, om **det identiske event allerede blev gemt**, og returnere det gamle resultat. Et helt nyt, udløbet forsøg skal afvises.

Det er backendens transaktion og unikke begrænsninger, som sikrer en enkelt databaseændring. HTTPS og en `Idempotency-Key`-header gør det ikke alene.

## Hvis stationen siger “PAUSET”

1. Find session og scan-ID i backendens status/audit. Serial Monitor viser ID'erne og HTTP-status, men ikke tokenet.
2. Afklar, om eventet allerede er gemt, endeligt afvist eller stadig uafklaret. Ret eventuelle token-rettigheder, certifikat eller API-konfiguration.
3. Hvis en permanent afvisning er korrekt, skal backend kunne returnere den matchende endelige afvisning beskrevet i API-kontrakten. Hvis den allerede blev gemt, skal backend returnere den oprindelige succes-kvittering.
4. For et bevidst genforsøg af det gemte event sættes `RETRY_PAUSED_SCAN_ON_BOOT` til `true` i `Config.h`, hvorefter firmware uploades/genstartes. **ID og UID forbliver uændrede.**
5. Sæt flaget tilbage til `false`, når fejlen er løst. Det er en indstilling til fejlafhjælpning, ikke almindelig daglig brug.

Undlad at bruge **Erase All Flash**, rydde NVS eller skifte stations-ID som genvej omkring en uafklaret registrering. En almindelig genstart sletter ikke recordet. En fastlåst fejl må løses i backend/konfigurationen, så historik og spærringer bliver bevaret.

## Brikkernes status

Brikken identificeres ved UID; brugerrelation og status ligger i databasen. Karantæne, tilbagekaldelse/sletning og en senere bevidst genaktivering er backend-handlinger.

En “slettet” brik skal bevares som spærret/tombstone med historik. Den må ikke automatisk blive til en ny, ukendt brik, der kan registreres frit. Backend skal også afvise, at stationen overtager en brik fra en anden bruger. Der er ingen kode her, som ændrer rettigheder eller ophæver spærringer.

UID-læsning beviser ikke, at en brik er original frem for en kopi med samme UID. Det er den afgrænsede identifikationsmekanisme i denne prototype.

## Moduler

| Fil | Ansvar |
| --- | --- |
| `RFID_Station_V3.ino` | `setup()` og `loop()`. |
| `Config.h` | GPIO, stationens ID og tidsgrænser. |
| `Secrets.example.h`, `Credentials.h` | Eksempel og indlæsning af jeres hemmelige konfiguration. |
| `RfidReader.h/.cpp` | RC522, SPI, fravær/tilstedeværelse og UID. |
| `StationNetwork.h/.cpp` | Wi-Fi og NTP; stopper på ufyldte eksempelværdier. |
| `StationApi.h/.cpp` | TLS, HTTPS-endpoints, begrænsede svartider og højst 2048 bytes response-body. |
| `StationProtocol.h/.cpp` | Kontrol af job, kvitteringer, UID og gemt record. Samme kode bruges i host-test. |
| `ScanStore.h/.cpp` | Ét varigt record i NVS, skrevet før HTTP. |
| `StationController.h/.cpp` | Job, frisk brik, lokal gemning, genforsøg og permanent afklaring. |

HTTP har særskilte grænser for TCP-forbindelse, TLS-handshake, I/O og læsning af body; et kald er stadig synkront og kan blokere i flere sekunder. Der er ingen lås eller tidskritisk relæpuls i denne station. Body behandles i begrænsede buffere, også når serveren bruger chunked encoding.

## Test, I skal gennemføre på udstyret

- Opret en bruger/session; fjern og vis én brik; se korrekt tilknytning i dashboardet.
- Lad en brik ligge på læseren, før en ny session oprettes: den skal kræve fjernelse/genindsættelse.
- Afbryd forbindelsen efter lokal gemning. Gendan den og kontrollér, at tilknytningen kun findes én gang.
- Lad backend gemme eventet, men fjern svaret. Genstart stationen og kontrollér samme resultat uden dublet.
- Prøv forkert station, udløbet/annulleret session, allerede tilknyttet brik, karantæne og tilbagekaldt brik.
- Prøv forkert token og se, at et uafklaret event bevares pauset, også efter genstart.
- Bekræft, at forkert CA/udløbet certifikat afvises, og at fravær af NTP ikke giver en usikker fallback.

Automatiserede protokoltests og kompilering er ikke en erstatning for de fysiske radio-, strøm- og forbindelsestests.

De portable host-tests er endnu ikke lagt i repositoryet. Ifølge firmwarens forfatter bygger de den samme protokol- og lagerkode som firmwaren, og **12 testgrupper med 181 kontroller bestod**. NVS-fejl er simulerede i testen. Kun et ægte `ESP_ERR_NVS_NOT_FOUND` for record-nøglen må starte en tom station; type-/læse-/namespacefejl stopper stationen og tillader ingen efterfølgende overskrivning.

## Interfacekilder

- ESP32 Preferences/NVS: <https://docs.espressif.com/projects/arduino-esp32/en/latest/api/preferences.html>
- ArduinoJson 7: <https://arduinojson.org/v7/api/json/deserializejson/>
- MFRC522: <https://github.com/miguelbalboa/rfid>

