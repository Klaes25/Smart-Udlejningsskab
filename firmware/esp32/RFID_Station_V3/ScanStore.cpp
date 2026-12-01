#include "ScanStore.h"
#include "Config.h"
#include <nvs.h>
#include <string.h>

bool ScanStore::begin(StationProtocol::Scan& scan) {
  opened_ = false;
  if (!preferences_.begin("rfid_v3", false)) return false;
  // Preferences::isKey() skjuler type-/læsefejl som false. Vi skal kunne
  // skelne et ægte manglende record fra et record, vi ikke kunne læse.
  nvs_handle_t handle;
  if (nvs_open("rfid_v3", NVS_READONLY, &handle) != ESP_OK) {
    preferences_.end();
    return false;
  }
  size_t storedLength = 0;
  esp_err_t error = nvs_get_str(handle, "scan", nullptr, &storedLength);
  if (error == ESP_ERR_NVS_NOT_FOUND) {
    nvs_close(handle);
    scan = StationProtocol::Scan{};
    opened_ = true;
    return true;
  }
  // Alle andre fejl betyder stop, også forkert NVS-type, tom streng og ukendt
  // lagringsfejl. Et uafklaret event må aldrig blive erstattet af en ny scanning.
  if (error != ESP_OK || storedLength < 2 || storedLength > StationProtocol::RECORD_BYTES) {
    nvs_close(handle);
    preferences_.end();
    return false;
  }
  char record[StationProtocol::RECORD_BYTES];
  size_t readLength = sizeof(record);
  error = nvs_get_str(handle, "scan", record, &readLength);
  nvs_close(handle);
  if (error != ESP_OK || readLength != storedLength || record[readLength - 1] != '\0' ||
      strlen(record) + 1 != readLength ||
      !StationProtocol::decodeRecord(record, readLength - 1, Config::Station::ID, scan)) {
    preferences_.end();
    return false;
  }
  opened_ = true;
  return true;
}

bool ScanStore::save(const StationProtocol::Scan& scan) {
  if (!opened_) return false;
  char record[StationProtocol::RECORD_BYTES];
  if (!StationProtocol::encodeScan(scan, record, sizeof(record), true)) return false;
  // Én NVS-nøgle med hele recordet: ikke fire adskilte skrivninger af ID og UID.
  // NVS commit foretages, før vi sender HTTP. Vi kontrollerer også læsningen bagefter.
  if (preferences_.putString("scan", record) != strlen(record)) {
    opened_ = false;
    preferences_.end();
    return false;
  }
  char check[StationProtocol::RECORD_BYTES];
  if (!preferences_.getString("scan", check, sizeof(check)) || strcmp(record, check) != 0) {
    opened_ = false;
    preferences_.end();
    return false;
  }
  return true;
}
