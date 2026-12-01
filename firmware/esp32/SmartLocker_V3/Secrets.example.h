#pragma once
#include <stdint.h>

// Kopiér til Secrets.h. Dette er en kompilerbar skabelon, ikke fungerende login.
// Secrets.h er ignoreret af Git. Ingen Azure-database- eller adminnøgle på skabets ESP32.
namespace Secrets {
static constexpr char WIFI_SSID[]="";
static constexpr char WIFI_PASSWORD[]="";
// Pi'ens DNS-navn/IP. Ved TLS skal navnet også passe til certifikatets SAN.
static constexpr char MQTT_HOST[]="";
constexpr uint16_t MQTT_PORT=8883;
static constexpr char MQTT_USERNAME[]="locker-01";
static constexpr char MQTT_PASSWORD[]="";
constexpr bool MQTT_USE_TLS=true;
static constexpr char MQTT_CA_CERT[]=R"CERT(
)CERT";
// Kun en bevidst isoleret laboratorietest må bruge ukrypteret MQTT.
constexpr bool ALLOW_PLAINTEXT_LAB=false;
// Pi kan tilbyde lokal NTP, hvis dens eget ur er korrekt. Ingen venteløkke i loop().
static constexpr char NTP_SERVER1[]="pool.ntp.org";
static constexpr char NTP_SERVER2[]="time.cloudflare.com";
}
