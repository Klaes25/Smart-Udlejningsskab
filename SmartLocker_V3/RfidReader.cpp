#include "RfidReader.h"
#include "Config.h"
#include <SPI.h>

RfidReader::RfidReader()
    : reader_(Config::Pins::RFID_SS, Config::Pins::RFID_RST) {}

void RfidReader::begin() {
    // ESP32's VSPI-pinout: SCK=18, MISO=19, MOSI=23, SS=21.
    SPI.begin(18, 19, 23, Config::Pins::RFID_SS);
    reader_.PCD_Init();
    delay(5); // Giv læseren et øjeblik efter initialisering.
    Serial.println("[RFID] RC522 initialiseret. Hold en brik hen til laeseren.");
    reader_.PCD_DumpVersionToSerial(); // Praktisk ved fejl på SPI/ledninger.
}

bool RfidReader::poll(String& uid) {
    // Undgå blokering af resten af ESP32-programmet.
    if (!reader_.PICC_IsNewCardPresent() || !reader_.PICC_ReadCardSerial()) {
        return false;
    }

    uid = "";
    for (byte i = 0; i < reader_.uid.size; ++i) {
        if (i != 0) uid += ':';
        if (reader_.uid.uidByte[i] < 0x10) uid += '0';
        uid += String(reader_.uid.uidByte[i], HEX);
    }
    uid.toUpperCase();

    // Frigør kortet korrekt, så næste scanning fungerer.
    reader_.PICC_HaltA();
    reader_.PCD_StopCrypto1();

    // En brik foran læseren må ikke generere hundredvis af hændelser.
    const unsigned long now = millis();
    if (seenAny_ && uid == lastUid_ &&
        now - lastSeenMs_ < Config::Timing::RFID_REPEAT_MS) {
        return false;
    }
    lastUid_ = uid;
    lastSeenMs_ = now;
    seenAny_ = true;
    return true;
}
