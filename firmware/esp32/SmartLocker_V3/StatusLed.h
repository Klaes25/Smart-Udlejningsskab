#pragma once
#include <Arduino.h>

// Små status-LED'er med seriemodstand. millis() styrer blink, PWM styrer lysstyrke.
class StatusLed {
public:
    enum class Signal { Idle, Pending, Granted, DoorOpen, Camera, SyncPending, Denied, Error };
    void begin();
    void show(Signal signal, uint32_t durationMs = 0);
    void loop();
private:
    Signal signal_ = Signal::Idle;
    uint32_t startedMs_ = 0;
    uint32_t durationMs_ = 0;
    bool pwm_ = false;
};
