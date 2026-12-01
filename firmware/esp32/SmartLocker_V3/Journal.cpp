#include "Journal.h"
#include "AccessRequest.h"
#include <esp_system.h>
#include <nvs.h>
#include <cstring>
#include <cstddef>

namespace {
template<size_t N> bool terminated(const char (&s)[N]) {
    return std::memchr(s,'\0',N)!=nullptr;
}
bool optionalId(const char (&s)[33]) {
    return terminated(s) && (s[0]=='\0' || AccessRequest::validId(s));
}
}

bool Journal::valid(const Snapshot& v) {
    if(v.magic!=0x4c4b5233 || v.version!=3 || v.count>CAPACITY || v.head>=CAPACITY ||
       v.nextSequence==0 || v.recoveryRequired>1 || v.checksum!=checksum(v)) return false;
    const Session& s=v.session;
    if(s.active>1 || s.simulated>1 || !optionalId(s.id) || !optionalId(s.requestId) ||
       !terminated(s.uid) || !terminated(s.action)) return false;
    if(s.active && (!AccessRequest::validId(s.id) || !AccessRequest::validId(s.requestId) ||
       !s.uid[0] || (strcmp(s.action,"loan")!=0 && strcmp(s.action,"return")!=0))) return false;
    for(uint32_t i=0;i<v.count;++i) {
        const Event& e=v.events[(v.head+i)%CAPACITY];
        if(!terminated(e.id) || !AccessRequest::validId(e.id) || !terminated(e.bootId) ||
           !AccessRequest::validId(e.bootId) || !optionalId(e.sessionId) ||
           !optionalId(e.requestId) || !optionalId(e.captureId) || !terminated(e.uid) ||
           !terminated(e.type) || !e.type[0] || !terminated(e.detail) || e.doorClosed>1 ||
           e.simulated>1 || e.sequence==0 || e.sequence>=v.nextSequence) return false;
    }
    return true;
}

uint32_t Journal::checksum(const Snapshot& value) {
    // CRC32 opdager beskadigede lokale data. Det er ikke kryptering/signering.
    uint32_t crc=0xffffffffU;
    const auto* bytes=reinterpret_cast<const uint8_t*>(&value);
    for(size_t i=0;i<offsetof(Snapshot,checksum);++i) {
        crc^=bytes[i];
        for(unsigned b=0;b<8;++b) crc=(crc>>1)^((crc&1U)?0xedb88320U:0U);
    }
    return ~crc;
}
void Journal::randomId(char (&target)[33]) {
    snprintf(target,sizeof(target),"%08lx%08lx%08lx%08lx",
        (unsigned long)esp_random(),(unsigned long)esp_random(),
        (unsigned long)esp_random(),(unsigned long)esp_random());
}
bool Journal::begin() {
    healthy_=false; saved_=Snapshot{};
    if(!prefs_.begin("locker-v3",false)) return false;
    // Preferences opretter namespace, men skjuler fejlkoden ved blob-læsning.
    // Den native NVS-læsning skelner en manglende key fra læse-/typefejl. En
    // beskadiget eksisterende transaktion må aldrig erstattes af en tom journal.
    nvs_handle_t handle;
    if(nvs_open("locker-v3",NVS_READONLY,&handle)!=ESP_OK) return false;
    size_t size=sizeof(candidate_);
    const esp_err_t readResult=nvs_get_blob(handle,"state",&candidate_,&size);
    nvs_close(handle);
    if(readResult==ESP_ERR_NVS_NOT_FOUND) {
        candidate_=Snapshot{};
        candidate_.magic=0x4c4b5233; candidate_.version=3;
        healthy_=true;
        return commit();
    }
    // Fejlagtige data slettes ikke automatisk: ellers kunne en aktiv transaktion forsvinde.
    if(readResult!=ESP_OK || size!=sizeof(candidate_)) return false;
    if(!valid(candidate_)) return false;
    saved_=candidate_;
    healthy_=true;
    return true;
}
bool Journal::commit() {
    candidate_.checksum=checksum(candidate_);
    if(!valid(candidate_)) {healthy_=false;return false;}
    // Preferences/NVS committer ét blob. Ved fejl bevares den kendte RAM-tilstand,
    // og ny adgang stoppes; vi fortsætter ikke, som om hændelsen var gemt.
    if(prefs_.putBytes("state",&candidate_,sizeof(candidate_))!=sizeof(candidate_)) {
        healthy_=false; return false;
    }
    saved_=candidate_;
    return true;
}
const Journal::Event* Journal::front() const {
    return healthy_ && saved_.count?&saved_.events[saved_.head]:nullptr;
}
bool Journal::contains(const char* id) const {
    if(!healthy_ || !id) return false;
    for(uint32_t i=0;i<saved_.count;++i)
        if(std::strcmp(saved_.events[(saved_.head+i)%CAPACITY].id,id)==0) return true;
    return false;
}
bool Journal::requireRecovery() {
    if(!healthy_) return false;
    if(saved_.recoveryRequired) return true; // Allerede gemt: undgå ekstra flashskrivning.
    candidate_=saved_;
    candidate_.recoveryRequired=1;
    return commit();
}
bool Journal::append(Event& event,const Session* nextSession,bool clearRecovery) {
    if(!healthy_ || saved_.count>=CAPACITY || saved_.nextSequence==UINT32_MAX) return false;
    if(clearRecovery && (saved_.count!=0 || !nextSession || nextSession->active!=0 ||
       !terminated(event.type) || std::strcmp(event.type,"recovery_resolved")!=0)) return false;
    candidate_=saved_;
    randomId(event.id); event.sequence=candidate_.nextSequence++;
    candidate_.events[(candidate_.head+candidate_.count)%CAPACITY]=event;
    ++candidate_.count;
    if(nextSession) candidate_.session=*nextSession;
    if(clearRecovery) candidate_.recoveryRequired=0;
    return commit();
}
bool Journal::acknowledge(const char* id) {
    if(!id) return false;
    const Event* event=front();
    if(!event || std::strcmp(event->id,id)!=0) return false;
    candidate_=saved_;
    candidate_.events[candidate_.head]=Event{};
    candidate_.head=(candidate_.head+1)%CAPACITY; --candidate_.count;
    return commit();
}
