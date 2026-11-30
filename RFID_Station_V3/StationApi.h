#pragma once
#include <Arduino.h>
#include "Config.h"
#include "StationProtocol.h"

struct ApiResponse {
  int status = 0;               // Negativ: transportfejl. 0: lokal konfigurationsfejl.
  bool bodyComplete = false;    // Ufuldstændige/for store svar må ikke blive kvitteringer.
  size_t length = 0;
  char body[Config::Http::MAX_RESPONSE_BYTES + 1]{};
};

class StationApi {
public:
  void pending(ApiResponse& response);
  void submit(const StationProtocol::Scan& scan, ApiResponse& response);
private:
  void request(const String& path, const char* payload, const char* eventId, ApiResponse& response);
};
