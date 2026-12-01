#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include <cstdint>

// Begrænset, holdbar udbakke. Det er hændelser, ALDRIG gemte oplåsningskommandoer.
// ESP32 sletter først den ældste hændelse efter Pi-programmets databasekvittering.
class Journal {
public:
    static constexpr uint32_t CAPACITY=16;
    struct Session {
        uint8_t active=0, simulated=0;
        char id[33]={}, requestId[33]={}, uid[30]={}, action[8]={};
    };
    struct Event {
        uint32_t sequence=0, uptimeMs=0;
        char id[33]={}, bootId[33]={}, sessionId[33]={}, requestId[33]={};
        char captureId[33]={}, uid[30]={}, type[25]={}, detail[32]={};
        uint8_t doorClosed=0, simulated=0;
    };
    bool begin();
    bool healthy() const { return healthy_; }
    uint32_t count() const { return saved_.count; }
    uint32_t freeSlots() const { return CAPACITY-saved_.count; }
    bool recoveryRequired() const { return saved_.recoveryRequired!=0; }
    const Session& activeSession() const { return saved_.session; }
    const Event* front() const;
    bool contains(const char* eventId) const;
    // Et hændelsesgab skal overleve genstart, også når ingen bruger er aktiv og
    // udbakken er fuld. Flaget kræver derfor ikke en ledig plads i eventkøen.
    bool requireRecovery();
    // nextSession=nullptr ændrer kun udbakken; ellers ændres begge i samme NVS-record.
    // clearRecovery kræver tom kø, eventtypen recovery_resolved og en inaktiv
    // nextSession. Flag, event og sessionsafslutning gemmes da samlet. Kalderen
    // skal først have kontrolleret lukket låge og gatewayens afklaring.
    bool append(Event& event,const Session* nextSession=nullptr,bool clearRecovery=false);
    bool acknowledge(const char* eventId);
    static void randomId(char (&target)[33]);
private:
    struct Snapshot {
        uint32_t magic=0,version=0,nextSequence=1,head=0,count=0;
        Session session;
        Event events[CAPACITY];
        uint8_t recoveryRequired=0;
        uint32_t checksum=0;
    };
    static uint32_t checksum(const Snapshot& value);
    static bool valid(const Snapshot& value);
    bool commit();
    // Begge buffere er medlemmer: ingen 4-5 kB lokal kopi på loop-taskens stack.
    Snapshot saved_{}, candidate_{};
    Preferences prefs_;
    bool healthy_=false;
};
