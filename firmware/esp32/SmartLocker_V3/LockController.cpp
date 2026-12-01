#include "LockController.h"
#include "Config.h"
#include <driver/gpio.h>

void LockController::setOutput(bool active) {
    if (!Config::Relay::HARDWARE_ENABLED) return; // Tørtest: ingen GPIO-puls.
    const bool high = Config::Relay::ACTIVE_LOW ? !active : active;
    gpio_set_level(static_cast<gpio_num_t>(Config::Pins::RELAY), high ? 1 : 0);
}

bool LockController::begin() {
    // Kaldes som det første i setup(). Inaktivt niveau indlæses før OUTPUT.
    // Ved reset er GPIO dog højimpedant: relæets hardware skal holde det inaktivt.
    if (Config::Relay::HARDWARE_ENABLED) {
        setOutput(false);
        gpio_set_direction(static_cast<gpio_num_t>(Config::Pins::RELAY), GPIO_MODE_OUTPUT);
    }
    esp_timer_create_args_t args = {};
    args.callback = &LockController::onTimer;
    args.arg = this;
    args.dispatch_method = ESP_TIMER_TASK;
    args.name = "lock_off";
    if (esp_timer_create(&args, &timer_) != ESP_OK) {
        setOutput(false);
        fault_ = true;
        return false;
    }
    return true;
}

LockController::Result LockController::pulse() {
    const uint32_t now = millis();
    portENTER_CRITICAL(&mux_);
    if (fault_ || timer_ == nullptr) {
        portEXIT_CRITICAL(&mux_);
        return Result::Fault;
    }
    if (active_) {
        portEXIT_CRITICAL(&mux_);
        return Result::Busy;
    }
    if (hasPulsed_ && uint32_t(now - lastStartMs_) < Config::Relay::MIN_INTERVAL_MS) {
        portEXIT_CRITICAL(&mux_);
        return Result::Cooldown;
    }
    hasPulsed_ = true;
    lastStartMs_ = now;
    finished_ = false;
    active_ = true;
    setOutput(true);
    portEXIT_CRITICAL(&mux_);

    // Timeren slukker også, hvis loop() venter på Wi-Fi, TLS eller MQTT.
    // Det er en softwaretimer, ikke en garanti mod strømsvigt eller hardwarefejl.
    if (esp_timer_start_once(timer_, uint64_t(Config::Relay::PULSE_MS) * 1000ULL) != ESP_OK) {
        portENTER_CRITICAL(&mux_);
        setOutput(false);
        active_ = false;
        fault_ = true;
        portEXIT_CRITICAL(&mux_);
        return Result::Fault;
    }
    return Config::Relay::HARDWARE_ENABLED ? Result::Started : Result::Simulated;
}

void LockController::onTimer(void* argument) {
    auto* self = static_cast<LockController*>(argument);
    // Ingen Serial, netværk eller allokering i timer-callbacken.
    portENTER_CRITICAL(&self->mux_);
    self->setOutput(false); // Sluk FØR active_ frigives til hovedprogrammet.
    self->active_ = false;
    self->finished_ = true;
    portEXIT_CRITICAL(&self->mux_);
}

bool LockController::active() {
    portENTER_CRITICAL(&mux_);
    const bool result = active_;
    portEXIT_CRITICAL(&mux_);
    return result;
}

bool LockController::ready() {
    const uint32_t now = millis();
    portENTER_CRITICAL(&mux_);
    const bool result = !fault_ && timer_ != nullptr && !active_ &&
        (!hasPulsed_ || uint32_t(now - lastStartMs_) >= Config::Relay::MIN_INTERVAL_MS);
    portEXIT_CRITICAL(&mux_);
    return result;
}

bool LockController::takeFinished() {
    portENTER_CRITICAL(&mux_);
    const bool result = finished_;
    finished_ = false;
    portEXIT_CRITICAL(&mux_);
    return result;
}
