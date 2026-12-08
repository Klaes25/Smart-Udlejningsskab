#pragma once
#include <Arduino.h>

// Pinplanen følger revision 3 af tegningen: ESP32 DevKit / WROOM-32.
// Tallene er GPIO-numre, ikke rækkenummeret på devboardets stik.
namespace Config {
namespace Pins {
constexpr uint8_t RFID_SS=21, RFID_RST=27;
constexpr uint8_t DHT_DATA=16, LED_GREEN=25, LED_RED=26;
constexpr uint8_t RELAY=33, DOOR=32, LIGHT=17;
}
namespace Locker { static constexpr char ID[]="01"; }
namespace Timing {
constexpr uint32_t RFID_REPEAT_MS=1500;
constexpr uint32_t CLIMATE_INTERVAL_MS=2500, CLIMATE_PUBLISH_MS=30000;
constexpr uint32_t WIFI_RETRY_MS=5000, MQTT_RETRY_MS=5000;
constexpr uint32_t ACCESS_TIMEOUT_MS=10000, REQUEST_RETRY_MS=1500;
constexpr uint32_t DOOR_DEBOUNCE_MS=80, LIGHT_SETTLE_MS=400;
constexpr uint32_t OPEN_TIMEOUT_MS=15000, CAPTURE_TIMEOUT_MS=15000;
constexpr uint32_t RESULT_TIMEOUT_MS=30000, EVENT_RETRY_MS=2000;
constexpr uint32_t STATE_PUBLISH_MS=5000;
}
namespace Door {
// Kontroller signalniveauet med åben og lukket låge.
constexpr uint8_t CLOSED_LEVEL=HIGH;
// Træk GPIO mod åben ved en afbrudt signalledning.
constexpr uint8_t INPUT_MODE=CLOSED_LEVEL==HIGH?INPUT_PULLDOWN:INPUT_PULLUP;
}
namespace Relay {
// Bevidst bevaret fra V2: begynd med tørtest uden fysisk tilsluttet lås.
// Sæt true EFTER kontrol af relæets 3,3 V-indgang, HIGH/LOW og tilladt låsepuls.
constexpr bool HARDWARE_ENABLED=false;
constexpr bool ACTIVE_LOW=true; // Uverificeret for netop jeres modul; skal måles/testes.
constexpr uint32_t PULSE_MS=300, MIN_INTERVAL_MS=5000;
static_assert(PULSE_MS>=50 && PULSE_MS<=1000,"Puls skal være 50-1000 ms");
static_assert(MIN_INTERVAL_MS>PULSE_MS,"Der skal være pause mellem låsepulser");
}
namespace Light {
    // GPIO17 styrer lyskædens relæmodul.
    constexpr bool HARDWARE_ENABLED = true;
    constexpr bool ACTIVE_LOW = false;
}
namespace Led {
// 8-bit PWM: 0=slukket, 255=fuld duty cycle. Modstandene skal stadig sidde i serie.
constexpr uint8_t BRIGHTNESS=128;
constexpr uint32_t PWM_HZ=1000;
}
}
