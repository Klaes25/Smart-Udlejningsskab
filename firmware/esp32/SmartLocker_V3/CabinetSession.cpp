#include "CabinetSession.h"

#include <cstring>

CabinetSession::CabinetSession(uint32_t settleMs, uint32_t openMs,
                             uint32_t captureMs, uint32_t resultMs)
    : settleMs_(settleMs), openMs_(openMs),
      captureMs_(captureMs), resultMs_(resultMs) {}

bool CabinetSession::elapsed(uint32_t nowMs, uint32_t intervalMs) const {
    // Unsigned subtraktion håndterer, at millis() passerer UINT32_MAX.
    // Klassen skal serviceres løbende; den kan ikke opdage en hel overset
    // omgang af 32-bit-uret. På selve fristtidspunktet er tiden udløbet.
    return uint32_t(nowMs - phaseStartedMs_) >= intervalMs;
}

bool CabinetSession::validCaptureId(const char* value) {
    if (value == nullptr) return false;
    for (unsigned int i = 0; i < 32; ++i) {
        const char c = value[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')))
            return false;
    }
    return value[32] == '\0';
}

bool CabinetSession::matchesCaptureId(const char* value) const {
    return validCaptureId(value) && std::strcmp(captureId_, value) == 0;
}

void CabinetSession::clearCapture() {
    std::memset(captureId_, 0, sizeof(captureId_));
}

void CabinetSession::setDoor(bool closed, uint32_t nowMs) {
    if (doorKnown_ && doorClosed_ == closed) return;
    doorKnown_ = true;
    doorClosed_ = closed;

    if (!closed) {
        // Billedet fra før en genåbning kan ikke længere beskrive den nye
        // situation i skabet. Et sent capture_done/resultat skal derfor afvises.
        clearCapture();
        switch (phase_) {
        case Phase::WaitingForOpen:
        case Phase::Open:
        case Phase::Settling:
        case Phase::AwaitingCapture:
        case Phase::AwaitingResult:
            phase_ = Phase::Open;
            phaseStartedMs_ = nowMs;
            break;
        case Phase::Idle:
        case Phase::Recovery:
            // Åbning uden godkendt session opretter ikke en ny session.
            // Recovery kræver en særskilt, kontrolleret afklaring i hovedkoden.
            break;
        }
    } else if (phase_ == Phase::Open) {
        phase_ = Phase::Settling;
        phaseStartedMs_ = nowMs;
    }
}

bool CabinetSession::start(uint32_t nowMs) {
    if (phase_ != Phase::Idle || !doorClosed()) return false;
    clearCapture();
    phase_ = Phase::WaitingForOpen;
    phaseStartedMs_ = nowMs;
    return true;
}

bool CabinetSession::requestCapture(const char* id, uint32_t nowMs) {
    if (phase_ != Phase::Settling || !doorClosed() ||
        !elapsed(nowMs, settleMs_) || !validCaptureId(id)) return false;

    std::memcpy(captureId_, id, sizeof(captureId_));
    phase_ = Phase::AwaitingCapture;
    phaseStartedMs_ = nowMs;
    return true;
}

bool CabinetSession::captureDone(const char* id, bool ok, uint32_t nowMs) {
    if (phase_ != Phase::AwaitingCapture || !doorClosed() ||
        elapsed(nowMs, captureMs_) || !matchesCaptureId(id)) return false;

    if (ok) {
        // Billedet er taget, så lampen kan slukkes. Selve afgørelsen om
        // genstanden kommer separat; derfor venter vi stadig på resultatet.
        phase_ = Phase::AwaitingResult;
        phaseStartedMs_ = nowMs;
    } else {
        forceRecovery();
    }
    return true;
}

bool CabinetSession::matchesResult(const char* id, uint32_t nowMs) const {
    return phase_ == Phase::AwaitingResult && doorClosed() &&
        !elapsed(nowMs, resultMs_) && matchesCaptureId(id);
}

void CabinetSession::finish() {
    phase_ = Phase::Idle;
    phaseStartedMs_ = 0;
    clearCapture();
    // Bevar den målte lågeposition. finish() betyder ikke, at lågen lukkes.
}

void CabinetSession::forceRecovery() {
    phase_ = Phase::Recovery;
    phaseStartedMs_ = 0;
    clearCapture();
}

bool CabinetSession::resolveRecovery() {
    if (phase_ != Phase::Recovery || !doorClosed()) return false;
    finish();
    return true;
}

CabinetSession::Due CabinetSession::tick(uint32_t nowMs) {
    switch (phase_) {
    case Phase::WaitingForOpen:
        if (elapsed(nowMs, openMs_)) {
            finish();
            return Due::NoOpenTimeout;
        }
        break;
    case Phase::Settling:
        if (doorClosed() && elapsed(nowMs, settleMs_))
            return Due::StartCapture;
        break;
    case Phase::AwaitingCapture:
        if (elapsed(nowMs, captureMs_)) {
            forceRecovery();
            return Due::CaptureTimeout;
        }
        break;
    case Phase::AwaitingResult:
        if (elapsed(nowMs, resultMs_)) {
            forceRecovery();
            return Due::ResultTimeout;
        }
        break;
    case Phase::Idle:
    case Phase::Open:
    case Phase::Recovery:
        break;
    }
    return Due::None;
}

bool CabinetSession::lightWanted() const {
    return (doorKnown_ && !doorClosed_) ||
        phase_ == Phase::Settling || phase_ == Phase::AwaitingCapture;
}
