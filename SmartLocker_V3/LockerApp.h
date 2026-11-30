#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include "Config.h"
#include "AccessRequest.h"
#include "CabinetSession.h"
#include "ClimateSensor.h"
#include "DoorSensor.h"
#include "Journal.h"
#include "LightController.h"
#include "LockController.h"
#include "MqttService.h"
#include "RfidReader.h"
#include "StatusLed.h"

// Samler komponenterne. Kun Arduino-loopet ændrer session og journal.
// MQTT-tasken transporterer kopier gennem køer og må aldrig drive låsen direkte.
class LockerApp {
public:
    void begin();
    void loop();
private:
    void header(JsonDocument& doc) const;
    bool sendJson(const char* suffix,JsonDocument& doc,bool retained=false);
    Journal::Event event(const char* type,const char* detail="") const;
    bool save(Journal::Event& e,const Journal::Session* next=nullptr,bool clearRecovery=false);
    void recover(const char* reason);
    void cancelAccess();
    void processTimers();
    void processDoor();
    void processMessages();
    void decision(JsonDocument& doc);
    void eventAck(JsonDocument& doc);
    void captureDone(JsonDocument& doc);
    void sessionResult(JsonDocument& doc);
    void recoveryResolve(JsonDocument& doc);
    bool currentSession(JsonDocument& doc) const;
    void startAccess(const String& uid);
    void sendAccess();
    void sendOutbox();
    void sendCapture();
    void publishState();
    void publishClimate();

    RfidReader rfid_;
    ClimateSensor climate_;
    DoorSensor door_;
    LightController light_;
    LockController lock_;
    StatusLed leds_;
    Journal journal_;
    MqttService mqtt_;
    AccessRequest access_{Config::Timing::ACCESS_TIMEOUT_MS};
    CabinetSession session_{Config::Timing::LIGHT_SETTLE_MS,Config::Timing::OPEN_TIMEOUT_MS,
        Config::Timing::CAPTURE_TIMEOUT_MS,Config::Timing::RESULT_TIMEOUT_MS};
    String pendingUid_;
    char bootId_[33]={},captureEventId_[33]={},recoveryId_[33]={};
    bool storageOk_=false,firstDoor_=true,stateDirty_=true;
    uint32_t epochSeen_=0,requestEpoch_=0,requestStartedMs_=0;
    uint32_t lastRequestSend_=0,lastEventSend_=0,lastStateSend_=0;
    uint32_t lastClimateSend_=0,lastCaptureSend_=0;
};
