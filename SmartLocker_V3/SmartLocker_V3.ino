// Åbn denne fil i Arduino IDE. Alle .h/.cpp-filer skal blive i samme sketchmappe.
// Hovedfilen er bevidst kort: LockerApp samler den kommenterede komponentkode.
#include "LockerApp.h"

LockerApp cabinet;

void setup() {
    cabinet.begin();
}

void loop() {
    cabinet.loop();
}
