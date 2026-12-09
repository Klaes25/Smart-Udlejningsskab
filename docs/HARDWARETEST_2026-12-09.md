# Hardwaretest 9. december 2026: udlån og aflevering i skabet

Første test af hele kæden på skabets hardware: RFID-scanning, godkendelse i Azure,
førbillede, fysisk oplåsning, lågesensor, lys, efterbillede, AI-vurdering og
ESP32's journal via Pi'en til Azure.

## Opsætning

| Led | Version og indstilling |
|---|---|
| ESP32 (SmartLocker V3) | Firmware fra PR #97, flashet 9/12. Billedvindue 25 s, lys tændt under adgang. |
| Skabets Pi | `main` på `b54b41a` (PR #96 og #97). `CABINET_BEFORE_CAPTURE=1`. |
| Kamera | Camera Module 3, fuldt synsfelt (640x360), **låst fokus 1,83 dioptrier**. Autofokus tog 7,0–7,2 s pr. billede, låst fokus 0,06–0,12 s (målt på Pi'en). |
| AI-model | `udlaan_model.tflite` fra 8/12, klasser `keypad`, `lcd`, `random_object`, `tom`. |
| Net | Pi og ESP32 på telefonhotspot (OnePlus). MQTT over TLS på Pi'ens broker. |
| Azure | Produktionsmiljøet `skab-dash`. |

Alle led kørte på rigtig hardware. Der blev ikke brugt simulerede beskeder.

## Resultater

Grænsen er den sikkerhed, modellen skal nå, før et billede afgøres. Den normale
grænse er 0,85. Under testen blev den midlertidigt sænket på Pi'en.

| # | Tid | Handling | Forventet | Modellens bud (sikkerhed) | Grænse | Resultat |
|---|---|---|---|---|---|---|
| 1 | 14:06 | Udlån | `tom` | tom (0,958) | 0,85 | ✅ `accepted`, udlån oprettet |
| 2 | 14:46 | Aflevering | `lcd` | keypad (0,726) | 0,85 | ⚠️ `uncertain`, udlån aktivt |
| 3 | 14:50 | Aflevering | `lcd` | lcd (0,831) | 0,85 | ⚠️ `uncertain`, udlån aktivt |
| 4 | 14:56 | Aflevering, LCD med bagsiden op | `lcd` | random_object (0,749) | 0,50 | ⚠️ `wrong_item`, udlån aktivt |
| 5 | 14:58 | Aflevering, displayet op | `lcd` | keypad (0,466) | 0,50 | ⚠️ `uncertain`, udlån aktivt |
| 6 | 15:00 | Aflevering, displayet op | `lcd` | lcd (0,541) | **0,30** | ✅ `accepted`, udlån afsluttet |

Sikkerhederne er fundet ved at køre modellen igen på de gemte efterbilleder.
Efterbillederne var skarpe, og genstanden var tydeligt synlig på alle.

### Tidslinje for den godkendte aflevering (test 6)

Fra ESP32's journal (UTC, dansk tid minus 1 time):

```
14:00:32  unlock_authorized  return     kort scannet, Azure godkendte, førbillede taget
14:00:36  door_opened
14:00:42  door_closed
14:00:43  capture_planned               efterbillede anmodet
14:00:43  session_confirmed  accepted   AI godkendte, ESP32 bekræftede
```

Fra lukket låge til bekræftet aflevering gik der cirka 1 s. Udlånet stod som
afsluttet i dashboardet.

## Konklusioner

- **Hele kæden virker på hardware.** RFID, Azure, førbillede, lås, lågesensor, lys,
  efterbillede, AI-vurdering og journal fungerede i alle seks forsøg.
- **Den sikre tilstand virker.** Ved usikker eller forkert genkendelse forblev
  udlånet aktivt og ventede på manuel kontrol (test 2–5). Ingen aflevering blev
  godkendt forkert.
- **Billedgenkendelsen af LCD'en er ikke god nok.** Sikkerheden for `lcd` lå mellem
  0,34 og 0,83, og ingen aflevering nåede den normale grænse på 0,85. Med bagsiden
  opad blev LCD'en ikke genkendt (test 4). Modellen skal gentrænes med billeder
  fra skabet med det fulde synsfelt, begge sider opad og i forskellige vinkler.
- **Den godkendte aflevering (test 6) krævede en midlertidig grænse på 0,30.**
  Den viser, at kæden kan afslutte en aflevering, men ikke at modellen er
  pålidelig.

## Hændelser under testdagen

- **Kameraet var for langsomt med autofokus.** Ved en tidligere test gik ESP32 i
  recovery efter cirka 7 s, fordi lokal-API'en afviste billedanmodningen, mens
  kameraet fokuserede. Rettet med låst fokus og PR #96/#97.
- **Pi'en genstartede kl. 13:34** midt i en opdatering. Filer, der lige var
  blevet skrevet, var tomme bagefter og blev gendannet fra Git. Årsagen er ukendt.
- **Pi'en genstartede kl. 14:03:41**, samtidig med at telefonhotspottet forsvandt.
  Efter genstarten kom Pi'en på et andet hotspot end ESP32, så ESP32 ikke kunne nå
  brokeren. Rettet ved at give OnePlus-hotspottet højest prioritet på Pi'en.
- **Uret uden net:** Efter genstarten kl. 14:40 startede MQTT-brokeren med et
  tidsstempel fra 4. december, indtil uret blev synkroniseret over nettet.
- **Lågen skiftede 10 gange mellem åben og lukket kl. 14:55:25–35** uden en
  tilhørende kortscanning. Det er ikke afklaret, om lågen blev åbnet ved hånd,
  eller om sensoren flimrede.
- **Test 3 tog cirka 7,5 s** fra første billedanmodning til resultat, og ESP32
  gentog anmodningen 6 gange. De andre tog under 1 s. Årsagen er ikke fundet.
  Forsøget lykkedes inden for ESP32's billedvindue.

## Ikke afprøvet

- Netudfald, hvor forbindelsen til Azure hænger i stedet for at blive afvist.
- Hvad andre enheder på hotspottet kan gøre mod MQTT-brokeren.
- Fast skabsnet og skolens net.

## Opfølgning

- Sæt AI-grænsen på Pi'en tilbage fra 0,30 til 0,85.
- Undersøg, om Pi'en er sat op til at genstarte, når nettet forsvinder.
  Siden 9/12 gemmes Pi'ens log over genstarter.
- Gentræn modellen med LCD-billeder fra skabet (#36).
- Afklar lågeskiftene kl. 14:55.

Billederne ligger privat på Pi'en i `raspberry_pi/billeder/afleveringer/skab-v3/`
og skal ikke i Git.
