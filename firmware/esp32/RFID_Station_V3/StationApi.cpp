#include "StationApi.h"
#include "Credentials.h"
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <stdlib.h>
#include <string.h>

namespace {
// Læs kun, når bytes er klar, og med en samlet deadline for body-delen.
int nextByte(NetworkClient& stream, uint32_t started) {
  while (static_cast<uint32_t>(millis() - started) < Config::Http::BODY_DEADLINE_MS) {
    if (stream.available()) return stream.read();
    if (!stream.connected()) return -1;
    delay(1);
  }
  return -1;
}
bool line(NetworkClient& stream, uint32_t started, char* buffer, size_t capacity, size_t& size) {
  size = 0;
  while (size + 1 < capacity) {
    const int c = nextByte(stream, started);
    if (c < 0) return false;
    if (c == '\r') {
      if (nextByte(stream, started) != '\n') return false;
      buffer[size] = '\0';
      return true;
    }
    if (c == '\n' || c < 32 || c > 126) return false;
    buffer[size++] = static_cast<char>(c);
  }
  return false;
}
bool appendBytes(NetworkClient& stream, uint32_t started, size_t count, ApiResponse& response) {
  if (count > Config::Http::MAX_RESPONSE_BYTES - response.length) return false;
  for (size_t i = 0; i < count; ++i) {
    const int c = nextByte(stream, started);
    if (c < 0) return false;
    response.body[response.length++] = static_cast<char>(c);
  }
  response.body[response.length] = '\0';
  return true;
}
bool readBody(HTTPClient& http, ApiResponse& response) {
  NetworkClient& stream = http.getStream();
  const uint32_t started = millis();
  String encoding = http.header("Transfer-Encoding");
  encoding.toLowerCase();
  if (encoding.length() && encoding != "chunked") return false;
  if (encoding == "chunked") {
    // HTTP chunked understøttes, men både payload, chunk-linjer og trailers er begrænsede.
    while (true) {
      char header[96];
      size_t headerLength = 0;
      if (!line(stream, started, header, sizeof(header), headerLength) || !headerLength) return false;
      char* extension = strchr(header, ';');
      if (extension) *extension = '\0';
      const size_t digits = strlen(header);
      if (!digits || digits > 8) return false;
      for (size_t i = 0; i < digits; ++i) {
        const char c = header[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return false;
      }
      const unsigned long chunk = strtoul(header, nullptr, 16);
      if (!chunk) {
        size_t trailers = 0;
        do {
          if (!line(stream, started, header, sizeof(header), headerLength)) return false;
          trailers += headerLength + 2;
          if (trailers > 512) return false;
        } while (headerLength);
        return true;
      }
      if (!appendBytes(stream, started, chunk, response) ||
          nextByte(stream, started) != '\r' || nextByte(stream, started) != '\n') return false;
    }
  }
  const int length = http.getSize();
  if (length >= 0) return appendBytes(stream, started, static_cast<size_t>(length), response);
  // HTTP/1.0 med Connection: close kan signalere body-slut ved at lukke forbindelsen.
  while (static_cast<uint32_t>(millis() - started) < Config::Http::BODY_DEADLINE_MS) {
    if (stream.available()) {
      if (!appendBytes(stream, started, 1, response)) return false;
    } else if (!stream.connected()) return true;
    else delay(1);
  }
  return false;
}
}

void StationApi::pending(ApiResponse& response) {
  request(String("/rfid/stations/") + Config::Station::ID + "/pending", nullptr, nullptr, response);
}

void StationApi::submit(const StationProtocol::Scan& scan, ApiResponse& response) {
  char payload[384];
  if (!StationProtocol::encodeScan(scan, payload, sizeof(payload), false)) {
    response = ApiResponse{};
    return;
  }
  request(String("/rfid/enrollment-sessions/") + scan.sessionId + "/scan", payload, scan.scanId, response);
}

void StationApi::request(const String& path, const char* payload, const char* eventId, ApiResponse& response) {
  response = ApiResponse{};
  WiFiClientSecure tls;
  tls.setCACert(Secrets::API_ROOT_CA);
  tls.setHandshakeTimeout(Config::Http::TLS_HANDSHAKE_SECONDS);
  HTTPClient http;
  http.setConnectTimeout(Config::Http::CONNECT_TIMEOUT_MS);
  http.setTimeout(Config::Http::IO_TIMEOUT_MS);
  http.setReuse(false);
  http.useHTTP10(true);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  const char* headers[] = {"Transfer-Encoding"};
  http.collectHeaders(headers, 1);
  if (!http.begin(tls, String(Secrets::API_BASE) + path)) return;
  http.addHeader("Authorization", String("Bearer ") + Secrets::STATION_TOKEN);
  http.addHeader("Accept", "application/json");
  http.addHeader("Accept-Encoding", "identity");
  if (payload) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Idempotency-Key", eventId);
    response.status = http.POST(String(payload));
  } else {
    response.status = http.GET();
  }
  if (response.status == 204) response.bodyComplete = true;
  else if (response.status > 0 && http.getSize() <= static_cast<int>(Config::Http::MAX_RESPONSE_BYTES)) {
    response.bodyComplete = readBody(http, response);
  }
  http.end();
}
