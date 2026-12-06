#pragma once
#include <stdint.h>
#include <stddef.h>

namespace Config {
namespace Pins {
constexpr uint8_t RFID_SS = 10;
constexpr uint8_t RFID_RST = 9;
constexpr uint8_t RFID_SCK = 12;
constexpr uint8_t RFID_MISO = 13;
constexpr uint8_t RFID_MOSI = 11;
}
namespace Station {
constexpr char ID[] = "enroller-01";
constexpr uint32_t RFID_POLL_MS = 50;
constexpr uint8_t CLEAR_SAMPLES = 5;
constexpr uint32_t JOB_POLL_MS = 2000;
constexpr uint32_t WIFI_RETRY_MS = 10000;
constexpr uint32_t RETRY_MIN_MS = 5000;
constexpr uint32_t RETRY_MAX_MS = 30000;
constexpr uint32_t MAX_JOB_SECONDS = 60;
constexpr uint64_t MIN_VALID_UNIX_TIME = 1700000000ULL;

// Kun ved bevidst fejlafhjælpning: efter backendkontrol og rettet token/API kan
// et pauset record genforsøges med PRÆCIS samme event-ID efter upload/genstart.
// Ingen data slettes. Sæt tilbage til false efter fejlafhjælpningen.
constexpr bool RETRY_PAUSED_SCAN_ON_BOOT = false;
}
namespace Http {
constexpr int32_t CONNECT_TIMEOUT_MS = 3000;
constexpr uint16_t IO_TIMEOUT_MS = 2000;
constexpr uint32_t TLS_HANDSHAKE_SECONDS = 5;
constexpr uint32_t BODY_DEADLINE_MS = 4000;
constexpr size_t MAX_RESPONSE_BYTES = 2048;
}
}
