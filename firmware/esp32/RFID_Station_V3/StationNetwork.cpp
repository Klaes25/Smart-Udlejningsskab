#include "StationNetwork.h"
#include "Config.h"
#include "Credentials.h"
#include "StationProtocol.h"
#include <WiFi.h>
#include <esp_sntp.h>
#include <time.h>
#include <string.h>

namespace {
volatile bool timeSynchronized = false;
void onTimeSync(struct timeval*) { timeSynchronized = true; }
bool placeholder(const char* value) {
  return !value || !*value || strstr(value, "CHANGE_ME") || strstr(value, "YOUR-");
}
bool safeApiBase() {
  const char* value = Secrets::API_BASE;
  const size_t length = strlen(value);
  if (placeholder(value) || strncmp(value, "https://", 8) || length < 12 || length > 240 || value[length - 1] == '/') return false;
  for (const char* p = value; *p; ++p) {
    if (*p <= 32 || *p > 126 || *p == '@' || *p == '?' || *p == '#' || *p == '\\') return false;
  }
  return value[8] != '/';
}
bool safeToken() {
  const size_t length = strlen(Secrets::STATION_TOKEN);
  if (placeholder(Secrets::STATION_TOKEN) || length < 16 || length > 2048) return false;
  for (const char* p = Secrets::STATION_TOKEN; *p; ++p) if (*p < 33 || *p > 126) return false;
  return true;
}
bool hasPemCertificate(const char* value) {
  // Parametertjekket virker for både eksempelkonfiguration og et udfyldt
  // certifikat uden compileradvarsler om foldede, altid-sande pointere.
  return value && strstr(value, "-----BEGIN CERTIFICATE-----") != nullptr &&
         strstr(value, "-----END CERTIFICATE-----") != nullptr;
}
}

bool StationNetwork::begin() {
  configured_ = !placeholder(Secrets::WIFI_SSID) && !placeholder(Secrets::WIFI_PASSWORD) &&
                safeApiBase() && safeToken() &&
                StationProtocol::validId(Config::Station::ID, 32) &&
                hasPemCertificate(Secrets::API_ROOT_CA) &&
                !placeholder(Secrets::NTP_SERVER_1) && !placeholder(Secrets::NTP_SERVER_2);
  if (!configured_) {
    Serial.println("[NET] Udfyld Secrets.h: WiFi, HTTPS API, stationstoken og rigtig CA. Netværk er stoppet.");
    return false;
  }
  timeSynchronized = false;
  sntp_set_time_sync_notification_cb(onTimeSync);
  WiFi.persistent(false);  // WiFi-oplysninger skal komme fra den valgte firmwarekonfiguration.
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(Secrets::WIFI_SSID, Secrets::WIFI_PASSWORD);
  lastRetry_ = millis();
  Serial.println("[NET] Forbinder til WiFi. HTTPS aktiveres først efter NTP-synkronisering.");
  return true;
}

bool StationNetwork::ready() const {
  return configured_ && WiFi.status() == WL_CONNECTED && timeSynchronized &&
         static_cast<uint64_t>(time(nullptr)) >= Config::Station::MIN_VALID_UNIX_TIME;
}

void StationNetwork::loop() {
  if (!configured_) return;
  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected && !wasConnected_) {
    Serial.println("[NET] WiFi tilsluttet; henter tid via NTP.");
    Serial.print("[NET] IP: ");
    Serial.println(WiFi.localIP());

    Serial.print("[NET] Gateway: ");
    Serial.println(WiFi.gatewayIP());

    Serial.print("[NET] DNS 1: ");
    Serial.println(WiFi.dnsIP(0));

    Serial.print("[NET] DNS 2: ");
    Serial.println(WiFi.dnsIP(1));
    configTime(0, 0, Secrets::NTP_SERVER_1, Secrets::NTP_SERVER_2);
  } else if (!connected && wasConnected_) {
    Serial.println("[NET] WiFi afbrudt. En evt. gemt scanning bevares.");
  }
  wasConnected_ = connected;
  if (!connected && static_cast<uint32_t>(millis() - lastRetry_) >= Config::Station::WIFI_RETRY_MS) {
    lastRetry_ = millis();
    WiFi.reconnect();
  }
  const bool nowReady = ready();
  if (nowReady && !timeWasReady_) Serial.println("[NET] Tid og WiFi klar til HTTPS med certifikatkontrol.");
  timeWasReady_ = nowReady;
}
