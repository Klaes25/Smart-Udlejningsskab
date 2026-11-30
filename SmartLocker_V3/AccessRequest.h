#pragma once
#include <cstdint>
#include <cstddef>

// Ren C++ uden hardware: ét igangværende spørgsmål til backend ad gangen.
// Et svar kan forbruges én gang, og kun mens det lokale tidsvindue er åbent.
class AccessRequest {
public:
    enum class Decision { Ignored, Granted, Denied, Expired };
    explicit AccessRequest(uint32_t timeoutMs) : timeoutMs_(timeoutMs) {}
    bool begin(const char* requestId, uint32_t nowMs);
    Decision consume(const char* requestId, bool granted, uint32_t nowMs);
    bool expire(uint32_t nowMs);
    void cancel();
    bool pending() const { return pending_; }
    const char* id() const { return id_; }
    static bool validId(const char* requestId);

private:
    char id_[33] = {};
    uint32_t startedMs_ = 0;
    uint32_t timeoutMs_;
    bool pending_ = false;
};
