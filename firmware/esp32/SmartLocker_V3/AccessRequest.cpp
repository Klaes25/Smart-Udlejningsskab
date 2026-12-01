#include "AccessRequest.h"
#include <cstring>

bool AccessRequest::validId(const char* value) {
    if (!value || std::strlen(value) != 32) return false;
    for (size_t i = 0; i < 32; ++i) {
        if (!((value[i] >= '0' && value[i] <= '9') ||
              (value[i] >= 'a' && value[i] <= 'f'))) return false;
    }
    return true;
}

bool AccessRequest::begin(const char* requestId, uint32_t nowMs) {
    if (pending_ || !validId(requestId)) return false;
    std::memcpy(id_, requestId, sizeof(id_));
    startedMs_ = nowMs;
    pending_ = true;
    return true;
}

bool AccessRequest::expire(uint32_t nowMs) {
    // Unsigned subtraktion virker også, når millis() løber rundt.
    if (!pending_ || uint32_t(nowMs - startedMs_) < timeoutMs_) return false;
    cancel();
    return true;
}

AccessRequest::Decision AccessRequest::consume(const char* requestId,
                                               bool granted, uint32_t nowMs) {
    if (!pending_) return Decision::Ignored;
    if (expire(nowMs)) return Decision::Expired;
    if (!validId(requestId) || std::strcmp(id_, requestId) != 0)
        return Decision::Ignored;
    // Forbrug FØR hovedprogrammet eventuelt aktiverer låsen.
    cancel();
    return granted ? Decision::Granted : Decision::Denied;
}

void AccessRequest::cancel() {
    pending_ = false;
    id_[0] = '\0';
}
