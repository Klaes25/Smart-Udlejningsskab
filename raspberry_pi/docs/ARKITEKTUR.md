# Foreløbig systemarkitektur

```text
 RFID/PIN -> backend (adgangskontrol) -> ESP32 -> lås/magnetkontakt
                                       |
                          låge-status til backend
                                       |
 Kamera -> Raspberry Pi 3 -> TFLite-modellen -> afleveringsvurdering
                                       |
                                  lokal SQLite
                                       |
                                  MQTT broker
                                       |
                                backend/dashboard
                                       |
                               Azure (senere)
```

**Dette ZIP-projekt implementerer kun Raspberry Pi/billedgenkendelse og F11/F12-**
**demologik samt lokal SQLite og valgfri MQTT-publicering.**

ESP32, RFID/PIN, backend, Azure og cloud-synkronisering er andre delprojekter.
CLI-flaget `--door-closed` er udelukkende en simulering indtil data fra en
fysisk magnetkontakt integreres. Udrul aldrig CLI-simuleringen som adgangsstyring.

En softmax-score må ikke bruges som eneste sikkerhedsgaranti: ukendte objekter
kan blive klassificeret med høj score. Test ukendte objekter og overvej flere
sensorer, manuel kontrol eller en konservativ beslutningsregel.
