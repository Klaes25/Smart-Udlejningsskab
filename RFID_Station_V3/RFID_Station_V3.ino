/*
 * RFID-registreringsstation V3: ESP32 + RC522 -> WiFi -> HTTPS-backend i Azure.
 * USB bruges til upload/strøm og valgfri fejlsøgning. Der kræves ingen PC-bro.
 *
 * Administrator vælger brugeren i webinterfacet. Backend opretter en kort session.
 * Denne station henter sessionen, læser ét UID og gemmer eventet lokalt før HTTPS.
 * En bruger/brik er først tilknyttet, når backend har bekræftet den præcise event.
 *
 * Kun UID-læsning: der skrives ikke på nøglebrikken. Ingen lås tilsluttes stationen.
 */
#include "StationController.h"

StationController station;

void setup() {
  Serial.begin(115200);
  station.begin();
}

void loop() {
  station.loop();
  delay(1);  // Giv systemets WiFi/RTOS-opgaver CPU-tid.
}
