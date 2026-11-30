#include "ClimateSensor.h"
#include "Config.h"
#include <math.h>

ClimateSensor::ClimateSensor() : dht_(Config::Pins::DHT_DATA, DHT22) {}

void ClimateSensor::begin() {
    dht_.begin();
    lastReadMs_ = millis();
    Serial.println("[DHT22] Sensor initialiseret. Foerste maaling om lidt.");
}

bool ClimateSensor::poll(float& tempC, float& humidityPct) {
    const unsigned long now = millis();
    if (now - lastReadMs_ < Config::Timing::CLIMATE_INTERVAL_MS) return false;
    lastReadMs_ = now;

    // Biblioteket håndterer timing. NaN betyder fejl/manglende forbindelse.
    humidityPct = dht_.readHumidity();
    tempC = dht_.readTemperature();
    if (isnan(humidityPct) || isnan(tempC)) {
        Serial.println("[DHT22] Kunne ikke laese sensoren. Tjek data/pull-up.");
        return false;
    }
    return true;
}
