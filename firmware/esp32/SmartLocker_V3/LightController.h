#pragma once
#include <Arduino.h>

// Den eksterne N-kanal MOSFET fungerer som kontakt i lyskædens minusledning.
// Klassen regulerer ikke forsyningen; step-down skal fysisk være indstillet til 4,5 V.
class LightController {
public:
    void begin();
    void set(bool on);
    bool on() const { return on_; }
private:
    bool on_=false;
};
