#include "StatusLed.h"
#include "Config.h"

void StatusLed::begin() {
    // Arduino-ESP32 3.x: LEDC bruger GPIO-nummer direkte.
    const bool green=ledcAttach(Config::Pins::LED_GREEN,Config::Led::PWM_HZ,8);
    const bool red=ledcAttach(Config::Pins::LED_RED,Config::Led::PWM_HZ,8);
    pwm_=green && red;
    if(!pwm_) {
        if(green) ledcDetach(Config::Pins::LED_GREEN);
        if(red) ledcDetach(Config::Pins::LED_RED);
        pinMode(Config::Pins::LED_GREEN,OUTPUT);pinMode(Config::Pins::LED_RED,OUTPUT);
        Serial.println("[LED] PWM fejlede; bruger almindelig taend/sluk.");
    }
    show(Signal::Idle);
}

void StatusLed::show(Signal signal, uint32_t durationMs) {
    signal_ = signal;
    startedMs_ = millis();
    durationMs_ = durationMs;
    loop();
}

void StatusLed::loop() {
    const uint32_t age = uint32_t(millis() - startedMs_);
    if (durationMs_ != 0 && age >= durationMs_) signal_ = Signal::Idle;
    const bool slow=(age/500U)%2U==0,fast=(age/100U)%2U==0;
    const bool green=signal_==Signal::Granted || signal_==Signal::DoorOpen ||
        ((signal_==Signal::Pending || signal_==Signal::SyncPending)&&slow) ||
        (signal_==Signal::Camera&&fast);
    const bool red=signal_==Signal::Error || (signal_==Signal::Denied&&fast);
    if(pwm_) {
        ledcWrite(Config::Pins::LED_GREEN,green?Config::Led::BRIGHTNESS:0);
        ledcWrite(Config::Pins::LED_RED,red?Config::Led::BRIGHTNESS:0);
    } else {
        digitalWrite(Config::Pins::LED_GREEN,green?HIGH:LOW);
        digitalWrite(Config::Pins::LED_RED,red?HIGH:LOW);
    }
}
