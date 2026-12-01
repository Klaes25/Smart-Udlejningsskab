#pragma once
#include <Arduino.h>
#include <MFRC522.h>

// Kun læsning af UID. Der programmeres ikke nye nøgler eller kort-UID'er.
class RfidReader {
public:
  enum class Result { Absent, PresentWithoutUid, UidRead };
  bool begin();
  Result readPresence(String& uid);
private:
  MFRC522 reader_;
};
