#pragma once
#include <Arduino.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/portmacro.h>

// Styrer kun en kort strøm-puls til relæet. Klassen kender IKKE lågens position.
// Slukning sker i ESP32's timer-task og er uafhængig af Arduino loop().
class LockController {
public:
    enum class Result { Started, Simulated, Busy, Cooldown, Fault };
    bool begin();
    Result pulse();
    bool active();
    bool ready();
    bool takeFinished();

private:
    static void onTimer(void* argument);
    void setOutput(bool active);
    esp_timer_handle_t timer_ = nullptr;
    portMUX_TYPE mux_ = portMUX_INITIALIZER_UNLOCKED;
    bool active_ = false;
    bool fault_ = false;
    bool finished_ = false;
    bool hasPulsed_ = false;
    uint32_t lastStartMs_ = 0;
};
