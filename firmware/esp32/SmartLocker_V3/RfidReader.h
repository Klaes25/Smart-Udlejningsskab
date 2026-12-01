#pragma once
#include <Arduino.h>
#include <MFRC522.h>

// Ansvar: Registrér EN brik og returnér dens UID som læsbar HEX-streng.
// Klassen skriver IKKE til RFID-brikken og afgør IKKE adgangsrettigheder.
class RfidReader {
public:
    RfidReader();
    void begin();

    // Returnerer true, når en NY scanning er registreret.
    // Udfylder uid, fx "A1:B2:C3:D4". Gentagelser filtreres kortvarigt.
    bool poll(String& uid);

private:
    MFRC522 reader_;
    String lastUid_;
    unsigned long lastSeenMs_ = 0;
    bool seenAny_ = false;
};
