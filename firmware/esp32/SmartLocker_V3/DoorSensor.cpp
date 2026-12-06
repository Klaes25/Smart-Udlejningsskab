#include "DoorSensor.h"
#include "Config.h"

void DoorSensor::begin() {
    pinMode(Config::Pins::DOOR,Config::Door::INPUT_MODE);
    raw_=digitalRead(Config::Pins::DOOR);
    rawSince_=millis();
}
bool DoorSensor::poll() {
    const uint32_t now=millis();
    const int value=digitalRead(Config::Pins::DOOR);
    if(value!=raw_) { raw_=value; rawSince_=now; }
    const bool next=raw_==Config::Door::CLOSED_LEVEL;
    if(next && uint32_t(now-rawSince_)<Config::Timing::DOOR_DEBOUNCE_MS) return false;
    if(known_ && next==closed_) return false;
    known_=true; closed_=next;
    return true;
}
bool DoorSensor::rawClosedNow() const {
    return digitalRead(Config::Pins::DOOR)==Config::Door::CLOSED_LEVEL;
}
