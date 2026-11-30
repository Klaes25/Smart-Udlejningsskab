#include "StationProtocol.h"
#include <ArduinoJson.h>
#include <string.h>

namespace StationProtocol {
namespace {
bool same(JsonVariantConst field, const char* expected) {
  return field.is<const char*>() && field.as<JsonString>().size() == strlen(expected) &&
         strcmp(field.as<const char*>(), expected) == 0;
}
bool copyField(JsonVariantConst field, char* output, size_t capacity) {
  if (!field.is<const char*>()) return false;
  const char* value = field.as<const char*>();
  const size_t length = strlen(value);
  if (!length || length >= capacity) return false;
  // Afvis kontroltegn og indlejret nul via ArduinoJson-strengens faktiske længde.
  if (field.as<JsonString>().size() != length) return false;
  for (size_t i = 0; i < length; ++i) if (static_cast<unsigned char>(value[i]) < 32) return false;
  memcpy(output, value, length + 1);
  return true;
}
bool parseDocument(const char* body, size_t length, JsonDocument& doc) {
  if (!body || !length || length > MAX_BODY) return false;
  const auto error = deserializeJson(doc, body, length, DeserializationOption::NestingLimit(3));
  return !error && doc.is<JsonObject>();
}
const char* phaseName(Phase phase) {
  switch (phase) {
    case Phase::Pending: return "pending";
    case Phase::Paused: return "paused";
    case Phase::Linked: return "linked";
    case Phase::Rejected: return "rejected";
    default: return "empty";
  }
}
bool validScan(const Scan& scan) {
  return validId(scan.stationId, 32) && validId(scan.sessionId, 64) &&
         validScanId(scan.scanId) && validUid(scan.uid) && scan.capturedAt > 0 &&
         scan.expiresAt > scan.capturedAt && scan.expiresAt - scan.capturedAt <= 60;
}
}

bool validId(const char* value, size_t maximum) {
  if (!value || !*value || strlen(value) > maximum) return false;
  for (const char* p = value; *p; ++p) {
    if (!( (*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') ||
           (*p >= '0' && *p <= '9') || *p == '_' || *p == '-')) return false;
  }
  return true;
}
bool validScanId(const char* value) {
  if (!value || strlen(value) != 32) return false;
  for (const char* p = value; *p; ++p) {
    if (!( (*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f'))) return false;
  }
  return true;
}
bool validUid(const char* value) {
  if (!value) return false;
  const size_t length = strlen(value);
  if (length != 11 && length != 20 && length != 29) return false;
  for (size_t i = 0; i < length; ++i) {
    if (i % 3 == 2) { if (value[i] != ':') return false; }
    else if (!( (value[i] >= '0' && value[i] <= '9') || (value[i] >= 'A' && value[i] <= 'F'))) return false;
  }
  return true;
}

bool parseJob(const char* body, size_t length, const char* stationId,
              uint64_t now, uint32_t maxSeconds, Job& job) {
  JsonDocument doc;
  Job candidate;
  if (!parseDocument(body, length, doc) || !same(doc["status"], "pending") ||
      !same(doc["station_id"], stationId) || !doc["expires_at"].is<uint64_t>() ||
      !copyField(doc["station_id"], candidate.stationId, sizeof(candidate.stationId)) ||
      !copyField(doc["session_id"], candidate.sessionId, sizeof(candidate.sessionId)) ||
      !copyField(doc["user_label"], candidate.userLabel, sizeof(candidate.userLabel)) ||
      !validId(candidate.stationId, 32) || !validId(candidate.sessionId, 64)) return false;
  candidate.expiresAt = doc["expires_at"].as<uint64_t>();
  if (candidate.expiresAt <= now || candidate.expiresAt - now > maxSeconds) return false;
  job = candidate;
  return true;
}

Receipt parseReceipt(const char* body, size_t length, const Scan& expected) {
  JsonDocument doc;
  if (!parseDocument(body, length, doc) || !same(doc["station_id"], expected.stationId) ||
      !same(doc["session_id"], expected.sessionId) || !same(doc["scan_id"], expected.scanId) ||
      !same(doc["uid"], expected.uid)) return Receipt::Invalid;
  if (same(doc["status"], "linked")) return Receipt::Linked;
  // Kun en eksplicit, permanent, matchende backendafvisning kan frigive køen.
  if (same(doc["status"], "rejected") && doc["final"].is<bool>() && doc["final"].as<bool>()) return Receipt::Rejected;
  return Receipt::Invalid;
}

bool encodeScan(const Scan& scan, char* output, size_t capacity, bool includeLocalState) {
  if (!validScan(scan)) return false;
  JsonDocument doc;
  doc["station_id"] = scan.stationId;
  doc["session_id"] = scan.sessionId;
  doc["scan_id"] = scan.scanId;
  doc["uid"] = scan.uid;
  if (includeLocalState) {
    if (scan.phase == Phase::Empty) return false;
    doc["schema"] = 1;
    doc["phase"] = phaseName(scan.phase);
    doc["captured_at"] = scan.capturedAt;
    doc["expires_at"] = scan.expiresAt;
    doc["http_status"] = scan.httpStatus;
    doc["reason"] = scan.reason;
  }
  if (measureJson(doc) >= capacity) return false;
  return serializeJson(doc, output, capacity) > 0;
}

bool decodeRecord(const char* body, size_t length, const char* stationId, Scan& scan) {
  JsonDocument doc;
  Scan candidate;
  if (length >= RECORD_BYTES || !parseDocument(body, length, doc) ||
      !doc["schema"].is<int>() || doc["schema"].as<int>() != 1 ||
      !same(doc["station_id"], stationId) || !doc["captured_at"].is<uint64_t>() ||
      !doc["expires_at"].is<uint64_t>() || !doc["http_status"].is<int>() ||
      !copyField(doc["station_id"], candidate.stationId, sizeof(candidate.stationId)) ||
      !copyField(doc["session_id"], candidate.sessionId, sizeof(candidate.sessionId)) ||
      !copyField(doc["scan_id"], candidate.scanId, sizeof(candidate.scanId)) ||
      !copyField(doc["uid"], candidate.uid, sizeof(candidate.uid))) return false;
  if (same(doc["phase"], "pending")) candidate.phase = Phase::Pending;
  else if (same(doc["phase"], "paused")) candidate.phase = Phase::Paused;
  else if (same(doc["phase"], "linked")) candidate.phase = Phase::Linked;
  else if (same(doc["phase"], "rejected")) candidate.phase = Phase::Rejected;
  else return false;
  candidate.capturedAt = doc["captured_at"].as<uint64_t>();
  candidate.expiresAt = doc["expires_at"].as<uint64_t>();
  candidate.httpStatus = doc["http_status"].as<int>();
  if (!doc["reason"].is<const char*>() || doc["reason"].as<JsonString>().size() >= sizeof(candidate.reason)) return false;
  const char* reason = doc["reason"].as<const char*>();
  if (doc["reason"].as<JsonString>().size() != strlen(reason)) return false;
  if (*reason && !validId(reason, 32)) return false;
  strcpy(candidate.reason, reason);
  if (!validScan(candidate)) return false;
  scan = candidate;
  return true;
}

bool isUnresolved(Phase phase) { return phase == Phase::Pending || phase == Phase::Paused; }
}
