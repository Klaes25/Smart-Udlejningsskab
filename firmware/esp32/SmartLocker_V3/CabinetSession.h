#pragma once

#include <cstdint>

// En godkendt brugers forløb fra åbnepuls til billedoptagelse og backend-svar.
// Klassen læser ingen GPIO og sender ingen MQTT-beskeder. Det gør reglerne
// testbare på en almindelig computer og holder hardware adskilt fra tilstand.
//
// Hovedprogrammet ejer klassen og kalder metoderne fra samme task. setDoor()
// skal have den allerede debounce-filtrerede lågetilstand. start() må kun
// kaldes efter adgangsgodkendelse; en fysisk åbning giver aldrig i sig selv
// brugeren en godkendt session. Lagring og unikke sessions-ID'er ejes udenfor.
class CabinetSession {
public:
    enum class Phase {
        Idle,
        WaitingForOpen,
        Open,
        Settling,
        AwaitingCapture,
        AwaitingResult,
        Recovery
    };

    enum class Due {
        None,
        StartCapture,
        NoOpenTimeout,
        CaptureTimeout,
        ResultTimeout
    };

    CabinetSession(uint32_t settleMs, uint32_t openMs,
                   uint32_t captureMs, uint32_t resultMs);

    // Før første måling er lågens position ukendt. Gentagne målinger af den
    // samme position må ikke nulstille ventetiderne.
    void setDoor(bool closed, uint32_t nowMs);

    // Kun en kendt lukket låge og Idle kan starte et nyt godkendt forløb.
    bool start(uint32_t nowMs);

    // Kalderen laver et FRISKT ID for hver optagelse: 32 små hextegn.
    // ID'et kopieres, så kalderens buffer ikke behøver leve videre.
    bool requestCapture(const char* captureId, uint32_t nowMs);

    // En kamerakvittering er kun gyldig for den aktuelle optagelse, mens
    // lågen stadig er lukket og fristen ikke er udløbet. ok betyder kun, at
    // billedet er taget; det betyder IKKE, at en aflevering er godkendt.
    bool captureDone(const char* captureId, bool ok, uint32_t nowMs);

    // Kontrollerer tilknytning og tidsfrist; fortolker ikke backendens resultat.
    // Kalderen skal gemme og behandle resultatet før et eventuelt finish().
    bool matchesResult(const char* captureId, uint32_t nowMs) const;

    void finish();
    void forceRecovery();
    bool resolveRecovery();

    // Kaldes løbende. Timeout-events returneres kun én gang, fordi de samtidig
    // ændrer tilstand. StartCapture gentages, indtil requestCapture() lykkes.
    // Kalderen journalfører de returnerede events; klassen skriver ikke flash.
    Due tick(uint32_t nowMs);

    Phase phase() const { return phase_; }
    bool doorKnown() const { return doorKnown_; }
    bool doorClosed() const { return doorKnown_ && doorClosed_; }
    const char* captureId() const { return captureId_; }
    bool lightWanted() const;

private:
    static bool validCaptureId(const char* value);
    bool matchesCaptureId(const char* value) const;
    void clearCapture();
    bool elapsed(uint32_t nowMs, uint32_t intervalMs) const;

    const uint32_t settleMs_;
    const uint32_t openMs_;
    const uint32_t captureMs_;
    const uint32_t resultMs_;

    Phase phase_ = Phase::Idle;
    bool doorKnown_ = false;
    bool doorClosed_ = false;
    uint32_t phaseStartedMs_ = 0;
    char captureId_[33] = {};
};
