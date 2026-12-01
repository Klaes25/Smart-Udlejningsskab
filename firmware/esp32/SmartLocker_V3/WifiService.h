#pragma once
#include <Arduino.h>

// Holder forbindelsen til lokal Wi-Fi kørende med genforsøg uden delay().
class WifiService {
public:
    void begin();
    void loop();
    bool isConnected() const;

private:
    unsigned long lastAttemptMs_ = 0;
    bool hadConnection_ = false;
};
