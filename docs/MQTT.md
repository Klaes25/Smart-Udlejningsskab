# MQTT-aftale

**Aftalt i gruppen 23. november 2026 · skrevet ind i repositoryet 26. november 2026**

Aftalen beskriver topics og beskeder mellem Arduino/ESP32, kameratjenesten og backend på skabets Raspberry Pi. Brokeren er Mosquitto på Pi'en. [Opsætning af broker](../infra/raspberry-pi/README.md) · [Pi-tjenesten](../services/local-api/README.md)

Punkter mærket **forslag** er endnu ikke godkendt af gruppen. Afsender og modtager skal være enige om dem, før de bruges på hardware.

## Regler

- Alle topics starter med `udlaansskab/<skab>/`. Det første skab hedder `skab1`. Skabsnavne bruger små bogstaver, tal og `_`, uden æ, ø og å.
- Beskeder er JSON. Undtagelsen er `<enhed>/forbindelse`, som er ren tekst (`online`/`offline`), fordi Last Will sendes af brokeren.
- Alle publiceringer bruger QoS 1. QoS 1 kan levere den samme besked flere gange, så modtageren skal tåle dubletter.
- Kun beskeder, der er markeret som retained herunder, må sendes retained.
- En anmodning har et `anmodning_id`, som svaret gentager. Id'er er 1–64 tegn: `A-Z a-z 0-9 _ -`.
- Modtageren validerer alle beskeder og afviser ukendte topics, ugyldig JSON, manglende felter og beskeder over 4 KB. Topic'et alene beviser ikke, hvem afsenderen er. Brokerens login og ACL afgør, hvem der må publicere hvor.

## Topics

| Topic | Retning | Retained | Indhold | Status |
| --- | --- | --- | --- | --- |
| `laage/status` | Arduino → backend og Pi | Ja | `{"lukket": true}` | Aftalt. Bruges af kameratjenesten og Pi-tjenesten. |
| `laas/status` | Arduino → backend | Ja | `{"laast": true}` | Topic aftalt. Feltnavnet `laast` er et **forslag**, som skal bekræftes med Arduino-koden. |
| `laas/kommando` | backend → Arduino | **Aldrig** | `{"kommando": "aabn", "kommando_id": "k1", "tidspunkt": "2026-11-26T10:00:00+00:00"}`. `kommando` er `aabn` eller `laas`. | Topic og værdier aftalt. Feltnavnene `kommando_id` og `tidspunkt` er et **forslag**. Ingen konto må endnu publicere her. |
| `laas/svar` | Arduino → backend | Nej | `{"kommando_id": "k1", "resultat": "udfoert", "aarsag": null}`. `resultat` er `udfoert` eller `afvist`. | **Forslag**, ikke i den oprindelige aftale. Adskiller kommandoens udfald fra den målte `laas/status`. |
| `kamera/anmodning` | backend → Pi | Nej | `{"anmodning_id": "a1", "forventet_type": "usb_stik", "udlaan_id": 42}` | Aftalt og implementeret i kameratjenesten. |
| `kamera/resultat` | Pi → backend | Nej | `anmodning_id`, `status`, `genkendt_type`, `sikkerhed`, `event_id` m.fl. | Aftalt. Status er `GODKENDT`, `AFVENTER_KONTROL`, `AFVENTER_LAAGE` eller `FEJL` og afventer gruppens godkendelse. |
| `adgang/anmodning` | Arduino → backend | Nej | RFID + PIN | Topic aftalt. Format mangler (#17). |
| `adgang/svar` | backend → Arduino | Nej | Godkendt eller afvist | Topic aftalt. Format mangler (#17). |
| `besked` | backend → Arduino | Nej | Besked til brugeren | Topic aftalt. Format mangler. |
| `<enhed>/forbindelse` | alle → backend | Ja | `online` / `offline` | Aftalt. `<enhed>` er `arduino`, `pi` eller `backend`. Sæt Last Will til `offline`. |

`pi/forbindelse` bruges af kameratjenesten. Pi-tjenesten i `services/local-api/` melder `backend/forbindelse`.

## Eksempler og fejltilstande

Lågen lukkes, og låsen er låst (retained, så en ny modtager kender tilstanden med det samme):

```text
udlaansskab/skab1/laage/status   {"lukket": true}
udlaansskab/skab1/laas/status    {"laast": true}
```

Kontrol af en aflevering:

```text
udlaansskab/skab1/kamera/anmodning  {"anmodning_id": "a1", "forventet_type": "usb_stik", "udlaan_id": 42}
udlaansskab/skab1/kamera/resultat   {"anmodning_id": "a1", "status": "GODKENDT", "genkendt_type": "usb_stik", "sikkerhed": 0.97, "event_id": "…", "udlaan_id": 42}
```

| Situation | Forventet adfærd |
| --- | --- |
| Lågens status er ukendt eller ugyldig | Kameratjenesten behandler lågen som ikke lukket og svarer aldrig `GODKENDT`. |
| Ugyldig `kamera/anmodning` med læsbart `anmodning_id` | Svar med `{"anmodning_id": "…", "status": "FEJL", "forklaring": "…"}`. Uden id sendes intet svar. |
| Samme besked leveres to gange (QoS 1) | Kameratjenesten sender det gemte svar igen. Pi-tjenesten gemmer hændelsen én gang. |
| Retained tilstand sendes igen ved genforbindelse | Pi-tjenesten gemmer kun en tilstand, når værdien ændres. |
| En enhed mister forbindelsen | Brokeren sender enhedens Last Will `offline` på `<enhed>/forbindelse`. |
| `laas/kommando` er retained, gentaget, ukendt eller for gammel | Arduinoen afviser kommandoen, låser ikke op og svarer `afvist` på `laas/svar`. **Forslag:** afvis `tidspunkt` ældre end 30 sekunder eller mere end 5 sekunder i fremtiden. |
| Netværk eller broker forsvinder | Låsen forbliver låst. Netværksfejl må aldrig give automatisk oplåsning. |

## Kendte begrænsninger

- ESP32-firmwaren i `firmware/esp32/SmartLocker_V3` bruger endnu sine egne topics (`locker/01/…`) og ikke denne aftale. Forskellene står i [MQTT-firmware.md](MQTT-firmware.md).
- Brokerens login og ACL giver endnu ingen konto lov til at publicere på `laas/kommando`. Rettigheden gives først til den autoriserede backend. [ACL](../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls)
- MQTT markerer kun en besked som retained, når den leveres ved et nyt abonnement. En retained kommando, der publiceres, mens Arduinoen allerede abonnerer, kommer frem uden markering. Kontrol af `kommando_id` og `tidspunkt` er derfor nødvendig ud over kontrollen af retain-flaget. Afprøvet med Mosquitto 2.1.2 den 26. november 2026.
- Arduinoen kan endnu ikke selv kontrollere, at en kommando kommer fra en autoriseret backend. Det kræver en signatur eller tilsvarende og hører under #22. Indtil da må låsen kun afprøves i et isoleret testmiljø.
- Tidsstemplet `tidspunkt` forudsætter, at Arduinoen kender det rigtige klokkeslæt, fx via NTP.
- Formatet for `adgang/*` og `besked` mangler.

[Arduino-simulator](../services/arduino-sim/README.md) · [Sikkerhedsgrundlag](SECURITY.md) · [Trusselsmodel](THREAT_MODEL.md)
