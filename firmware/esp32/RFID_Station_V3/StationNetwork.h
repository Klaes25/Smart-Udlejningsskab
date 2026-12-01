#pragma once
#include <Arduino.h>

class StationNetwork {
public:
  bool begin();
  void loop();
  bool ready() const;
private:
  bool configured_ = false;
  bool wasConnected_ = false;
  bool timeWasReady_ = false;
  uint32_t lastRetry_ = 0;
};
