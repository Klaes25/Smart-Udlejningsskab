#include "LightController.h"
#include "Config.h"
void LightController::begin() {
    if(Config::Light::HARDWARE_ENABLED) {
        digitalWrite(Config::Pins::LIGHT,LOW);
        pinMode(Config::Pins::LIGHT,OUTPUT);
    }
}
void LightController::set(bool on) {
    if(on==on_) return;
    on_=on;
    if(Config::Light::HARDWARE_ENABLED)
        digitalWrite(Config::Pins::LIGHT,on?HIGH:LOW);
}
