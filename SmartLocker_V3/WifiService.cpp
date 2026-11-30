#include "WifiService.h"
#include "Config.h"
#include <WiFi.h>
#include <time.h>

// Egne adgangsoplysninger skal i Secrets.h (ignoreres af Git).
// Secrets.example.h bruges kun som kompilerbar skabelon.
#if __has_include("Secrets.h")
    #include "Secrets.h"
#else
    #include "Secrets.example.h"
#endif

void WifiService::begin() {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    lastAttemptMs_ = millis();
    WiFi.begin(Secrets::WIFI_SSID, Secrets::WIFI_PASSWORD);
    Serial.println("[WiFi] Proever at forbinde...");
}

bool WifiService::isConnected() const {
    return WiFi.status() == WL_CONNECTED;
}

void WifiService::loop() {
    if (isConnected()) {
        if (!hadConnection_) {
            hadConnection_ = true;
            Serial.print("[WiFi] Forbundet. Lokal IP: ");
            Serial.println(WiFi.localIP());
            // Asynkron tidsindstilling; ingen venteløkke i sensorkoden.
            configTime(0, 0, Secrets::NTP_SERVER1, Secrets::NTP_SERVER2);
        }
        return;
    }
    if (hadConnection_) {
        hadConnection_ = false;
        Serial.println("[WiFi] Forbindelsen blev afbrudt.");
    }
    if (millis() - lastAttemptMs_ >= Config::Timing::WIFI_RETRY_MS) {
        lastAttemptMs_ = millis();
        Serial.println("[WiFi] Genopretter forbindelsen...");
        WiFi.reconnect();
    }
}
