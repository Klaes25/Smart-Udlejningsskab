#pragma once
#include <stddef.h>
#include <stdint.h>

// Denne modulgrænse er uden Arduino/GPIO. De samme funktioner kan testes på PC.
namespace StationProtocol {
constexpr size_t MAX_BODY = 2048;
constexpr size_t RECORD_BYTES = 768;
enum class Phase { Empty, Pending, Paused, Linked, Rejected };
enum class Receipt { Invalid, Linked, Rejected };

struct Job {
  char stationId[33]{};
  char sessionId[65]{};
  char userLabel[65]{};
  uint64_t expiresAt = 0;
};

struct Scan {
  Phase phase = Phase::Empty;
  char stationId[33]{};
  char sessionId[65]{};
  char scanId[33]{};
  char uid[30]{};
  uint64_t capturedAt = 0;
  uint64_t expiresAt = 0;
  int httpStatus = 0;
  char reason[33]{};
};

bool validId(const char* value, size_t maximum);
bool validUid(const char* value);
bool validScanId(const char* value);
bool parseJob(const char* body, size_t length, const char* stationId,
              uint64_t now, uint32_t maxSeconds, Job& job);
Receipt parseReceipt(const char* body, size_t length, const Scan& expected);
bool encodeScan(const Scan& scan, char* output, size_t capacity, bool includeLocalState);
bool decodeRecord(const char* body, size_t length, const char* stationId, Scan& scan);
bool isUnresolved(Phase phase);
}
