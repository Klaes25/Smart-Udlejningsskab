#include "RfidReader.h"
#include "Config.h"
#include <SPI.h>

bool RfidReader::begin() {
  SPI.begin(Config::Pins::RFID_SCK, Config::Pins::RFID_MISO,
            Config::Pins::RFID_MOSI, Config::Pins::RFID_SS);
  reader_.PCD_Init(Config::Pins::RFID_SS, Config::Pins::RFID_RST);
  const byte version = reader_.PCD_ReadRegister(MFRC522::VersionReg);
  return version != 0x00 && version != 0xFF;
}

RfidReader::Result RfidReader::readPresence(String& uid) {
  byte atqa[2];
  byte size = sizeof(atqa);
  // WUPA ser også en brik i HALT. En brik, der allerede lå på læseren, tæller
  // derfor ikke automatisk som en ny brik, når en ny bruger vælges i dashboardet.
  const auto status = reader_.PICC_WakeupA(atqa, &size);
  if (status == MFRC522::STATUS_TIMEOUT) return Result::Absent;
  if (status != MFRC522::STATUS_OK || !reader_.PICC_ReadCardSerial()) {
    return Result::PresentWithoutUid;
  }
  uid = "";
  uid.reserve(29);
  for (byte i = 0; i < reader_.uid.size; ++i) {
    if (i) uid += ':';
    if (reader_.uid.uidByte[i] < 0x10) uid += '0';
    uid += String(reader_.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  reader_.PICC_HaltA();
  reader_.PCD_StopCrypto1();
  return Result::UidRead;
}
