#pragma once
#include <Arduino.h>
#include <DHT.h>

// DHT22: temperatur (C) og relativ luftfugtighed (%).
// Måler med mindst 2,5 sekunders mellemrum.
class ClimateSensor {
public:
    ClimateSensor();
    void begin();
    bool poll(float& tempC, float& humidityPct);

private:
    DHT dht_;
    unsigned long lastReadMs_ = 0;
};
