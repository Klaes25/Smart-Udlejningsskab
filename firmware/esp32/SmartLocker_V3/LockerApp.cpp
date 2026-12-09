#include "LockerApp.h"
#include <cstring>
#include <ctime>

namespace {
using Phase=CabinetSession::Phase;
const char* phaseName(Phase phase) {
    switch(phase) {
    case Phase::Idle:return "idle";
    case Phase::WaitingForOpen:return "waiting_for_open";
    case Phase::Open:return "open";
    case Phase::Settling:return "settling";
    case Phase::AwaitingCapture:return "awaiting_capture";
    case Phase::AwaitingResult:return "awaiting_result";
    case Phase::Recovery:return "recovery";
    }
    return "unknown";
}
bool textEquals(JsonVariantConst value,const char* expected) {
    return value.is<const char*>() && strcmp(value.as<const char*>(),expected)==0;
}
bool trueValue(JsonVariantConst value) { return value.is<bool>() && value.as<bool>(); }
bool validOutcome(const char* value) {
    return value && (!strcmp(value,"accepted") || !strcmp(value,"wrong_item") ||
                    !strcmp(value,"uncertain") || !strcmp(value,"error"));
}
}

void LockerApp::begin() {
    // Låsens inaktive niveau/timer oprettes før RFID, DHT og netværk kan vente.
    const bool lockOk=lock_.begin();
    Serial.begin(115200);
    leds_.begin(); light_.begin(); door_.begin();
    Journal::randomId(bootId_);
    storageOk_=journal_.begin();
    Serial.println("\n[BOOT] SmartLocker V3: ESP32 -> Pi MQTT -> Azure.");
    Serial.println(Config::Relay::HARDWARE_ENABLED?"[LOCK] Fysisk puls aktiveret.":
        "[LOCK] TOERTEST. Ingen fysisk laasepuls; simulated=true i beskederne.");
    if(!lockOk) leds_.show(StatusLed::Signal::Error);
    if(!storageOk_) recover("Journal kunne ikke laeses. Ingen automatisk sletning.");
    else if(journal_.activeSession().active || journal_.recoveryRequired())
        recover("Genstart midt i et forloeb. Gateway/admin skal afstemme det.");
    rfid_.begin(); climate_.begin();
    if(!mqtt_.begin(bootId_)) {
        Serial.println("[NET] Task/koe kunne ikke startes. Ingen ny adgang.");
        leds_.show(StatusLed::Signal::Error);
    }
}
void LockerApp::header(JsonDocument& doc) const {
    doc["schema"]=3; doc["locker_id"]=Config::Locker::ID; doc["boot_id"]=bootId_;
}
bool LockerApp::sendJson(const char* suffix,JsonDocument& doc,bool retained) {
    char json[MqttService::PAYLOAD_SIZE];
    if(measureJson(doc)>=sizeof(json)) return false;
    serializeJson(doc,json,sizeof(json));
    return mqtt_.send(suffix,json,retained);
}
Journal::Event LockerApp::event(const char* type,const char* detail) const {
    Journal::Event e;
    const auto& active=journal_.activeSession();
    strlcpy(e.bootId,bootId_,sizeof(e.bootId));
    strlcpy(e.type,type,sizeof(e.type)); strlcpy(e.detail,detail,sizeof(e.detail));
    strlcpy(e.sessionId,active.id,sizeof(e.sessionId));
    strlcpy(e.requestId,active.requestId,sizeof(e.requestId));
    strlcpy(e.uid,active.uid,sizeof(e.uid));
    strlcpy(e.captureId,session_.captureId(),sizeof(e.captureId));
    e.uptimeMs=millis(); e.doorClosed=door_.known() && door_.closed();
    e.simulated=active.active?active.simulated:!Config::Relay::HARDWARE_ENABLED;
    return e;
}
bool LockerApp::save(Journal::Event& e,const Journal::Session* next,bool clearRecovery) {
    if(journal_.append(e,next,clearRecovery)) {stateDirty_=true;return true;}
    storageOk_=journal_.healthy();
    // Fuld kø overskriver ikke ældre hændelser. Det kræver afstemning, hvis en
    // fysisk ændring ikke kunne gemmes. En defekt journal kræver lokal fejlsøgning.
    recover("Haendelsen kunne ikke gemmes (fuld koe eller flashfejl).");
    return false;
}
void LockerApp::recover(const char* reason) {
    // Bevar også et hændelsesgap uden aktiv lånesession gennem en genstart.
    if(journal_.healthy() && !journal_.requireRecovery()) storageOk_=false;
    if(session_.phase()!=Phase::Recovery || !recoveryId_[0]) Journal::randomId(recoveryId_);
    session_.forceRecovery(); cancelAccess();
    leds_.show(StatusLed::Signal::Error); stateDirty_=true;
    Serial.printf("[RECOVERY] %s\n",reason);
}
void LockerApp::cancelAccess() {
    access_.cancel(); pendingUid_="";
}

void LockerApp::processTimers() {
    char previousCapture[33];
    strlcpy(previousCapture,session_.captureId(),sizeof(previousCapture));
    const auto due=session_.tick(millis());
    if(due==CabinetSession::Due::None) return;
    if(due==CabinetSession::Due::StartCapture) {
        char captureId[33]; Journal::randomId(captureId);
        if(!session_.requestCapture(captureId,millis())) return;
        auto e=event("capture_planned");
        if(save(e)) {
            strlcpy(captureEventId_,e.id,sizeof(captureEventId_));
            lastCaptureSend_=millis()-Config::Timing::REQUEST_RETRY_MS;
            leds_.show(StatusLed::Signal::Camera);
        }
        return;
    }
    if(due==CabinetSession::Due::NoOpenTimeout) {
        auto e=event("session_unused","door_never_opened");
        const Journal::Session cleared;
        if(save(e,&cleared)) {
            leds_.show(StatusLed::Signal::Denied,3000);
            Serial.println("[SESSION] Laagen blev ikke aabnet. Ingen genstand registreret.");
        }
        return;
    }
    auto e=event(due==CabinetSession::Due::CaptureTimeout?"capture_timeout":"result_timeout");
    strlcpy(e.captureId,previousCapture,sizeof(e.captureId));
    save(e);
    recover("Kamera/resultat svarede ikke i tide. Ingen godkendt aflevering.");
}
void LockerApp::processDoor() {
    if(!door_.poll()) return;
    const bool unexpectedOpen=!door_.closed() && session_.phase()==Phase::Idle;
    char oldCapture[33];strlcpy(oldCapture,session_.captureId(),sizeof(oldCapture));
    session_.setDoor(door_.closed(),millis());
    // Lyset skifter før NVS/JSON. Det lokale forløb afhænger ikke af cloudens svartid.
    light_.set(session_.lightWanted() || access_.pending());
    if(!door_.closed()) {
        cancelAccess();
        if(session_.phase()!=Phase::Recovery) leds_.show(StatusLed::Signal::DoorOpen);
    } else if(session_.phase()==Phase::Settling) {
        leds_.show(StatusLed::Signal::Camera);
    } else if(session_.phase()==Phase::Idle) {
        leds_.show(StatusLed::Signal::Idle);
    }
    auto e=event(door_.closed()?"door_closed":"door_opened",firstDoor_?"initial":"changed");
    if(oldCapture[0] && !door_.closed()) {
        strlcpy(e.captureId,oldCapture,sizeof(e.captureId));
        strlcpy(e.detail,"capture_invalidated",sizeof(e.detail));
        captureEventId_[0]='\0';
    }
    if(storageOk_) save(e);
    // Indholdet kan være ændret uden et godkendt brugerforløb. En efterfølgende
    // lukning må derfor ikke automatisk gøre inventaret troværdigt igen.
    if(unexpectedOpen) recover(firstDoor_?"Laagen var aaben ved opstart. Kontroller inventaret.":
        "Laagen blev aabnet uden aktiv session. Kontroller inventaret.");
    firstDoor_=false; stateDirty_=true;
    Serial.printf("[DOOR] raw=%d, %s.\n",door_.raw(),door_.closed()?"lukket":"aaben");
}

void LockerApp::startAccess(const String& uid) {
    // En brokerforbindelse er ikke en tilladelse. Pi/cloud skal svare på denne scanning.
    if(access_.pending()) return;
    if(!mqtt_.connected() || !storageOk_ || !journal_.healthy() || journal_.count()!=0 ||
       session_.phase()!=Phase::Idle || !session_.doorClosed() || !door_.rawClosedNow() || !lock_.ready()) {
        Serial.println("[ACCESS] Ikke klar: tjek net, lukket laage, journal og recovery.");
        leds_.show(StatusLed::Signal::Denied,2500); return;
    }
    char id[33];Journal::randomId(id);
    requestEpoch_=mqtt_.epoch();requestStartedMs_=millis();
    if(!access_.begin(id,requestStartedMs_)) return;
    pendingUid_=uid; lastRequestSend_=millis()-Config::Timing::REQUEST_RETRY_MS;
    leds_.show(StatusLed::Signal::Pending); stateDirty_=true;
    light_.set(true);
    publishState();
    sendAccess();
}
void LockerApp::sendAccess() {
    if(!access_.pending() || !mqtt_.connected() || mqtt_.epoch()!=requestEpoch_ ||
       uint32_t(millis()-lastRequestSend_)<Config::Timing::REQUEST_RETRY_MS) return;
    JsonDocument doc;header(doc);
    doc["request_id"]=access_.id(); doc["uid"]=pendingUid_;
    doc["simulated"]=!Config::Relay::HARDWARE_ENABLED;
    doc["timeout_ms"]=Config::Timing::ACCESS_TIMEOUT_MS;
    if(sendJson("/access/request",doc)) lastRequestSend_=millis();
}
void LockerApp::decision(JsonDocument& doc) {
    if(!mqtt_.connected() || mqtt_.epoch()!=requestEpoch_ ||
       !textEquals(doc["boot_id"],bootId_) || !doc["request_id"].is<const char*>() ||
       !doc["granted"].is<bool>()) return;
    const char* request=doc["request_id"].as<const char*>();
    const bool granted=doc["granted"].as<bool>();
    Journal::Session next;
    if(granted) {
        if(!trueValue(doc["gateway_ready"]) || !trueValue(doc["camera_ready"]) ||
           !trueValue(doc["session_saved"]) || !doc["session_id"].is<const char*>() ||
           !AccessRequest::validId(doc["session_id"].as<const char*>()) ||
           !(textEquals(doc["action"],"loan") || textEquals(doc["action"],"return")) ||
           !doc["simulated"].is<bool>() || doc["simulated"].as<bool>()!=!Config::Relay::HARDWARE_ENABLED)
            return;
        if(!session_.doorClosed() || !door_.rawClosedNow() || session_.phase()!=Phase::Idle || journal_.count()!=0 ||
           !storageOk_ || !journal_.healthy() || !lock_.ready()) {cancelAccess();return;}
        next.active=1;next.simulated=!Config::Relay::HARDWARE_ENABLED;
        strlcpy(next.id,doc["session_id"].as<const char*>(),sizeof(next.id));
        strlcpy(next.requestId,request,sizeof(next.requestId));
        strlcpy(next.uid,pendingUid_.c_str(),sizeof(next.uid));
        strlcpy(next.action,doc["action"].as<const char*>(),sizeof(next.action));
    }
    const auto answer=access_.consume(request,granted,millis());
    if(answer==AccessRequest::Decision::Ignored) return;
    pendingUid_="";stateDirty_=true;
    if(answer!=AccessRequest::Decision::Granted) {
        leds_.show(StatusLed::Signal::Denied,3000);
        Serial.println("[ACCESS] Afvist/udloebet. Ingen laasepuls."); return;
    }
    // Journal + aktiv session gemmes FØR fysisk oplåsning. Gentagne svar kan ikke
    // give en ny puls, fordi AccessRequest allerede er forbrugt ovenfor.
    auto e=event("unlock_authorized",next.action);
    strlcpy(e.sessionId,next.id,sizeof(e.sessionId));
    strlcpy(e.requestId,next.requestId,sizeof(e.requestId));
    strlcpy(e.uid,next.uid,sizeof(e.uid));
    e.simulated=next.simulated;
    if(!save(e,&next)) return;
    // NVS-gemning kan tage tid. Genkontroller den samme forbindelse, tidsfrist
    // og den fysiske indgang ved det lokale beslutningspunkt før pulsen.
    // Ingen netværksmåling kan bevise, at forbindelsen ikke forsvinder bagefter.
    if(!mqtt_.connected() || mqtt_.epoch()!=requestEpoch_ || !door_.rawClosedNow() ||
       uint32_t(millis()-requestStartedMs_)>=Config::Timing::ACCESS_TIMEOUT_MS) {
        recover("Betingelser aendrede sig under gemning. Ingen laasepuls.");return;
    }
    if(!session_.start(millis())) {recover("Session kunne ikke startes.");return;}
    const auto result=lock_.pulse();
    if(result==LockController::Result::Started || result==LockController::Result::Simulated) {
        leds_.show(StatusLed::Signal::Granted,1500);
        Serial.println(result==LockController::Result::Simulated?
            "[LOCK] Simuleret puls. Aabn/laeg/luk manuelt under testen.":"[LOCK] Kort aabnepuls startet.");
    } else {
        auto failed=event("unlock_failed"); const Journal::Session clear;
        if(save(failed,&clear)) session_.finish();
        leds_.show(StatusLed::Signal::Error);
    }
}

bool LockerApp::currentSession(JsonDocument& doc) const {
    const auto& s=journal_.activeSession();
    return s.active && textEquals(doc["boot_id"],bootId_) && textEquals(doc["session_id"],s.id);
}
void LockerApp::captureDone(JsonDocument& doc) {
    if(!currentSession(doc) || !door_.rawClosedNow() || !doc["capture_id"].is<const char*>() || !doc["ok"].is<bool>()) return;
    const bool ok=doc["ok"].as<bool>();
    if(ok && !trueValue(doc["frame_saved"])) return;
    const char* id=doc["capture_id"].as<const char*>();
    if(!session_.captureDone(id,ok,millis())) return;
    stateDirty_=true;
    // Et korrekt billede er endnu ikke et godkendt udlån. Vent på kandidatresultatet.
    if(ok) {
        light_.set(session_.lightWanted() || access_.pending());
        Serial.println("[CAMERA] Aktuelt billede gemt. Lys slukket; afventer vurdering.");
    } else {
        auto e=event("capture_failed");strlcpy(e.captureId,id,sizeof(e.captureId));save(e);
        recover("Pi kunne ikke tage/gemme billedet.");
    }
}
void LockerApp::sessionResult(JsonDocument& doc) {
    if(!currentSession(doc) || !doc["capture_id"].is<const char*>() ||
       !doc["outcome"].is<const char*>() || !trueValue(doc["candidate_saved"])) return;
    const char* id=doc["capture_id"].as<const char*>();
    const char* outcome=doc["outcome"].as<const char*>();
    if(!validOutcome(outcome) || !door_.rawClosedNow() || !session_.matchesResult(id,millis())) return;
    auto e=event("session_confirmed",outcome);
    const Journal::Session clear;
    if(!save(e,&clear)) return;
    // Dette er ESP32'ens holdbare accept af AKTUELT billede/lukket låge.
    // Pi må først afslutte udlånet/afleveringen, når denne event er gemt hos Pi.
    session_.finish();captureEventId_[0]='\0';stateDirty_=true;
    light_.set(session_.lightWanted() || access_.pending());
    leds_.show(StatusLed::Signal::SyncPending);
    Serial.println("[SESSION] Bekraeftelse gemt paa ESP32; afventer Pi's commit-kvittering.");
}
void LockerApp::eventAck(JsonDocument& doc) {
    if(!doc["event_id"].is<const char*>() || !trueValue(doc["stored"])) return;
    const char* id=doc["event_id"].as<const char*>();
    const auto* front=journal_.front();
    if(!front || strcmp(front->id,id)!=0) return;
    const bool confirmation=strcmp(front->type,"session_confirmed")==0;
    // Gemte transportbytes er ikke nok til en afslutning: Pi skal have committed
    // den logiske registrering i sin holdbare journal/database og cloud-udbakke.
    if(confirmation && !trueValue(doc["committed"])) return;
    const bool accepted=confirmation && strcmp(front->detail,"accepted")==0;
    if(!journal_.acknowledge(id)) {storageOk_=false;recover("Kunne ikke gemme kvittering.");return;}
    lastEventSend_=millis()-Config::Timing::EVENT_RETRY_MS;stateDirty_=true;
    if(confirmation) {
        if(accepted) {
            const bool synced=trueValue(doc["cloud_synced"]);
            leds_.show(synced?StatusLed::Signal::Granted:StatusLed::Signal::SyncPending,5000);
            Serial.println(synced?"[SESSION] Registreret og synkroniseret til cloud.":
                "[SESSION] Registreret lokalt paa Pi; afventer cloudsynkronisering.");
        } else {
            leds_.show(StatusLed::Signal::Denied,5000);
            Serial.println("[SESSION] Ikke godkendt. Udlån skal forblive aabent / til kontrol.");
        }
    }
}
void LockerApp::recoveryResolve(JsonDocument& doc) {
    if(session_.phase()!=Phase::Recovery || !storageOk_ || !journal_.healthy() || journal_.count()!=0 ||
       !session_.doorClosed() || !door_.rawClosedNow() || !textEquals(doc["boot_id"],bootId_) ||
       !textEquals(doc["session_id"],journal_.activeSession().id) ||
       !textEquals(doc["recovery_id"],recoveryId_) || !trueValue(doc["confirmed"])) return;
    // Kun gatewayens topic-rettighed må kunne sende dette efter manuel/autoriseret
    // afstemning. Kommandoen nulstiller tilstand; den åbner ALDRIG låsen.
    auto e=event("recovery_resolved");const Journal::Session clear;
    if(!save(e,&clear,true)) return;
    session_.resolveRecovery();recoveryId_[0]='\0';stateDirty_=true;
    leds_.show(StatusLed::Signal::SyncPending,2000);
}
void LockerApp::processMessages() {
    MqttService::Message message;
    for(unsigned n=0;n<8 && mqtt_.receive(message);++n) {
        if(!mqtt_.connected() || message.epoch!=mqtt_.epoch()) continue;
        JsonDocument doc;
        if(deserializeJson(doc,message.payload) || !doc.is<JsonObject>() ||
           !doc["schema"].is<int>() || doc["schema"].as<int>()!=3 ||
           !textEquals(doc["locker_id"],Config::Locker::ID)) continue;
        if(!strcmp(message.suffix,"/access/decision")) decision(doc);
        else if(!strcmp(message.suffix,"/event/ack")) eventAck(doc);
        else if(!strcmp(message.suffix,"/capture/done")) captureDone(doc);
        else if(!strcmp(message.suffix,"/session/result")) sessionResult(doc);
        else if(!strcmp(message.suffix,"/recovery/resolve")) recoveryResolve(doc);
    }
}

void LockerApp::sendOutbox() {
    const auto* e=journal_.front();
    if(!e || !mqtt_.connected() || uint32_t(millis()-lastEventSend_)<Config::Timing::EVENT_RETRY_MS) return;
    JsonDocument doc; header(doc);
    // Genudsend det OPRINDELIGE boot-ID og event-ID, også efter ESP32-genstart.
    doc["boot_id"]=e->bootId;doc["event_id"]=e->id;doc["sequence"]=e->sequence;
    doc["type"]=e->type;doc["detail"]=e->detail;doc["uptime_ms"]=e->uptimeMs;
    doc["session_id"]=e->sessionId;doc["request_id"]=e->requestId;doc["capture_id"]=e->captureId;
    doc["uid"]=e->uid;doc["door_closed"]=bool(e->doorClosed);doc["simulated"]=bool(e->simulated);
    if(sendJson("/event",doc)) lastEventSend_=millis();
}
void LockerApp::sendCapture() {
    if(session_.phase()!=Phase::AwaitingCapture || !mqtt_.connected() || !storageOk_ ||
       !journal_.healthy() || !captureEventId_[0] || journal_.contains(captureEventId_) ||
       uint32_t(millis()-lastCaptureSend_)<Config::Timing::REQUEST_RETRY_MS) return;
    // capture_planned skal først være kvitteret som gemt på Pi. Den holdbare
    // event er audit; KUN denne friske besked må bede kameraet om at arbejde.
    JsonDocument doc;header(doc);
    doc["session_id"]=journal_.activeSession().id;doc["capture_id"]=session_.captureId();
    doc["simulated"]=bool(journal_.activeSession().simulated);
    doc["light_on"]=light_.on();doc["door_closed"]=true;
    if(sendJson("/capture/request",doc)) lastCaptureSend_=millis();
}
void LockerApp::publishState() {
    if(!mqtt_.connected() || (!stateDirty_ && uint32_t(millis()-lastStateSend_)<Config::Timing::STATE_PUBLISH_MS)) return;
    JsonDocument doc;header(doc);
    doc["phase"]=phaseName(session_.phase());doc["door_known"]=door_.known();
    doc["door_closed"]=door_.known() && door_.closed();doc["light_on"]=light_.on();
    doc["session_id"]=journal_.activeSession().id;doc["capture_id"]=session_.captureId();
    doc["recovery_id"]=session_.phase()==Phase::Recovery?recoveryId_:"";
    doc["pending_request_id"]=access_.pending()?access_.id():"";
    doc["journal_count"]=journal_.count();doc["storage_ok"]=storageOk_ && journal_.healthy();
    doc["lock_ready"]=lock_.ready();doc["simulated"]=!Config::Relay::HARDWARE_ENABLED;
    doc["uptime_ms"]=millis();
    if(sendJson("/state",doc,true)) {lastStateSend_=millis();stateDirty_=false;}
}
void LockerApp::publishClimate() {
    float temperature,humidity;
    if(!climate_.poll(temperature,humidity)) return;
    Serial.printf("[DHT22] %.1f C / %.1f %%\n",temperature,humidity);
    if(!mqtt_.connected() || uint32_t(millis()-lastClimateSend_)<Config::Timing::CLIMATE_PUBLISH_MS) return;
    JsonDocument doc;header(doc);
    doc["temp_c"]=temperature;doc["humidity_pct"]=humidity;
    doc["sample_uptime_ms"]=millis();
    const time_t utc=std::time(nullptr);
    if(utc>=1704067200) doc["sample_unix_s"]=static_cast<int64_t>(utc);
    if(sendJson("/climate",doc,true)) lastClimateSend_=millis();
}

void LockerApp::loop() {
    // Fysiske input og timeout prioriteres før nye netværksbeskeder.
    processTimers(); processDoor();light_.set(session_.lightWanted() || access_.pending());leds_.loop();
    if(lock_.takeFinished()) Serial.println("[LOCK] Puls slukket; laageposition kommer fra KY-025.");
    const uint32_t epoch=mqtt_.epoch();
    if(!mqtt_.connected() || epoch!=epochSeen_) {
        if(access_.pending()) {cancelAccess();leds_.show(StatusLed::Signal::Denied,2500);}
        if(epoch!=epochSeen_) {
            stateDirty_=true;lastEventSend_=millis()-Config::Timing::EVENT_RETRY_MS;
        }
        epochSeen_=epoch;
    }
    if(access_.expire(millis())) {
        pendingUid_="";leds_.show(StatusLed::Signal::Denied,3000);stateDirty_=true;
        Serial.println("[ACCESS] Intet rettidigt svar. Scan igen senere.");
    }
    processMessages();light_.set(session_.lightWanted() || access_.pending());
    if(!lock_.active()) {
        String uid;
        if(rfid_.poll(uid)) startAccess(uid);
        publishClimate();
    }
    sendAccess();sendOutbox();sendCapture();publishState();
    delay(1); // Scheduler-pause, ikke blink/pulsstyring. Ingen sekunderlange delay().
}
