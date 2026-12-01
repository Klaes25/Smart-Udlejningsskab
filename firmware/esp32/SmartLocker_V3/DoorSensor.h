#pragma once
#include <Arduino.h>

// Åbning reagerer straks. Lukning kræver 80 ms uden skift: en mulig åbning
// må ikke godkende et gammelt kamerabillede under debounce-ventetiden.
// Klassen måler lågeposition. Den beviser ikke, at låsen mekanisk er gået i indgreb.
class DoorSensor {
public:
    void begin();
    bool poll(); // true ved første stabile måling og senere stabile ændringer.
    bool known() const { return known_; }
    bool closed() const { return closed_; }
    int raw() const { return raw_; }
    bool rawClosedNow() const; // Frisk elektrisk kontrol lige før en kritisk beslutning.
private:
    int raw_=HIGH;
    bool known_=false, closed_=false;
    uint32_t rawSince_=0;
};
