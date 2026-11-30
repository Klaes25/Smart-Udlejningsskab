#pragma once
#include <Preferences.h>
#include "StationProtocol.h"

class ScanStore {
public:
  bool begin(StationProtocol::Scan& scan);
  bool save(const StationProtocol::Scan& scan);
private:
  Preferences preferences_;
  bool opened_ = false;
};
