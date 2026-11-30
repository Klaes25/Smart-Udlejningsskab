#pragma once
#include <Arduino.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/queue.h>
#include <atomic>
#include "WifiService.h"

// Én netværkstask ejer alle Wi-Fi/TLS/MQTT-klienter. loop() arbejder kun med køer.
// Derfor kan en DNS/TLS-timeout ikke standse lågesensoren eller lysstyringen.
class MqttService {
public:
    static constexpr size_t PAYLOAD_SIZE=1024;
    struct Message {
        char suffix[48]={};
        char payload[PAYLOAD_SIZE]={};
        uint32_t epoch=0,createdMs=0,ttlMs=0;
        bool retained=false;
    };
    bool begin(const char* bootId);
    bool connected() const { return connected_.load(); }
    uint32_t epoch() const { return epoch_.load(); }
    // true betyder kun lagt i RAM-kø, IKKE modtaget/gemt af Pi eller Azure.
    bool send(const char* suffix,const char* payload,bool retained=false,uint32_t ttlMs=2000);
    bool receive(Message& message);
private:
    static void runTask(void* self);
    void run();
    bool configure();
    bool connectBroker();
    void onMessage(char* topic,uint8_t* payload,unsigned int length);
    WifiService wifi_;
    WiFiClient plain_;
    WiFiClientSecure tls_;
    PubSubClient client_;
    QueueHandle_t tx_=nullptr,rx_=nullptr;
    TaskHandle_t task_=nullptr;
    std::atomic<bool> connected_{false};
    std::atomic<uint32_t> epoch_{0};
    String base_;
    char bootId_[33]={};
};
