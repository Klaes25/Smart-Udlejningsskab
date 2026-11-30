#include "MqttService.h"
#include "Config.h"
#include <ArduinoJson.h>
#include <cstring>
#include <ctime>
#if __has_include("Secrets.h")
#include "Secrets.h"
#else
#include "Secrets.example.h"
#endif

namespace {
bool containsCertificate(const char* text) {
    return text && strstr(text,"-----BEGIN CERTIFICATE-----")!=nullptr;
}
}

bool MqttService::begin(const char* bootId) {
    strlcpy(bootId_,bootId,sizeof(bootId_));
    tx_=xQueueCreate(6,sizeof(Message)); rx_=xQueueCreate(8,sizeof(Message));
    if(!tx_ || !rx_) return false;
    // Netværket må blokere i sin egen task. Arduino-loopet og låsens timer fortsætter.
    return xTaskCreate(&runTask,"locker_network",12288,this,1,&task_)==pdPASS;
}
bool MqttService::send(const char* suffix,const char* payload,bool retained,uint32_t ttlMs) {
    if(!tx_ || !connected() || !suffix || !payload ||
       strlen(suffix)>=sizeof(Message::suffix) || strlen(payload)>=PAYLOAD_SIZE) return false;
    Message message;
    strlcpy(message.suffix,suffix,sizeof(message.suffix));
    strlcpy(message.payload,payload,sizeof(message.payload));
    message.epoch=epoch(); message.createdMs=millis();
    message.ttlMs=ttlMs; message.retained=retained;
    return xQueueSend(tx_,&message,0)==pdTRUE;
}
bool MqttService::receive(Message& message) {
    return rx_ && xQueueReceive(rx_,&message,0)==pdTRUE;
}
void MqttService::runTask(void* self) { static_cast<MqttService*>(self)->run(); }

bool MqttService::configure() {
    if(!Secrets::WIFI_SSID[0] || !Secrets::MQTT_HOST[0] ||
       !Secrets::MQTT_USERNAME[0] || !Secrets::MQTT_PASSWORD[0]) {
        Serial.println("[NET] Udfyld Wi-Fi og Pi-broker i Secrets.h. Ingen adgang offline.");
        return false;
    }
    base_=String("locker/")+Config::Locker::ID;
    if(Secrets::MQTT_USE_TLS) {
        if(!containsCertificate(Secrets::MQTT_CA_CERT)) {
            Serial.println("[NET] MQTT CA-certifikat mangler. Certifikatkontrol omgaas ikke.");
            return false;
        }
        tls_.setCACert(Secrets::MQTT_CA_CERT);
        tls_.setHandshakeTimeout(5); tls_.setTimeout(1000);
        client_.setClient(tls_);
    } else {
        if(!Secrets::ALLOW_PLAINTEXT_LAB) return false;
        Serial.println("[NET] LAB: ukrypteret MQTT er bevidst tilvalgt.");
        plain_.setTimeout(1000); client_.setClient(plain_);
    }
    client_.setServer(Secrets::MQTT_HOST,Secrets::MQTT_PORT);
    if(!client_.setBufferSize(1536)) return false;
    client_.setSocketTimeout(1); client_.setKeepAlive(15);
    client_.setCallback([this](char* t,uint8_t* p,unsigned int n){onMessage(t,p,n);});
    return true;
}
bool MqttService::connectBroker() {
    const String clientId=String("locker-")+Config::Locker::ID+"-esp32";
    JsonDocument will;
    will["schema"]=3; will["locker_id"]=Config::Locker::ID;
    will["boot_id"]=bootId_; will["online"]=false;
    String payload; serializeJson(will,payload);
    const String status=base_+"/status";
    // Clean session. Oplåsning er altid et nyt spørgsmål med en kort lokal frist.
    if(!client_.connect(clientId.c_str(),Secrets::MQTT_USERNAME,Secrets::MQTT_PASSWORD,
        status.c_str(),1,true,payload.c_str(),true)) return false;
    static const char* topics[]={"/access/decision","/event/ack","/capture/done",
                                 "/session/result","/recovery/resolve"};
    for(const char* suffix:topics) {
        if(!client_.subscribe((base_+suffix).c_str(),1)) {client_.disconnect();return false;}
    }
    epoch_.fetch_add(1); // Main opdager genforbindelse selv mellem to loop-kald.
    connected_.store(true);
    will["online"]=true; will["simulated"]=!Config::Relay::HARDWARE_ENABLED;
    payload=""; serializeJson(will,payload);
    client_.publish(status.c_str(),payload.c_str(),true);
    Serial.println("[MQTT] Forbundet til Pi-broker.");
    return true;
}
void MqttService::onMessage(char* topic,uint8_t* payload,unsigned int length) {
    if(length==0 || length>=PAYLOAD_SIZE || memchr(payload,'\0',length)!=nullptr) return;
    const size_t prefix=base_.length();
    if(strncmp(topic,base_.c_str(),prefix)!=0 || topic[prefix]!='/') return;
    if(strlen(topic+prefix)>=sizeof(Message::suffix)) return;
    Message message;
    strlcpy(message.suffix,topic+prefix,sizeof(message.suffix));
    memcpy(message.payload,payload,length); message.payload[length]='\0';
    message.epoch=epoch(); message.createdMs=millis();
    // Kopi af bytes; ingen pointer ind i MQTT-bibliotekets genbrugte buffer.
    if(xQueueSend(rx_,&message,0)!=pdTRUE)
        Serial.println("[MQTT] Modtagekoe fuld. Gateway skal genforsoege.");
}
void MqttService::run() {
    if(!configure()) {vTaskDelete(nullptr);return;}
    wifi_.begin();
    bool first=true,notice=false;
    uint32_t lastAttempt=0;
    for(;;) {
        wifi_.loop();
        if(!wifi_.isConnected()) {
            connected_.store(false);
            if(client_.connected()) client_.disconnect();
            vTaskDelay(pdMS_TO_TICKS(20)); continue;
        }
        if(Secrets::MQTT_USE_TLS && std::time(nullptr)<1704067200) {
            if(!notice) {Serial.println("[NET] Afventer korrekt NTP-tid til TLS.");notice=true;}
            vTaskDelay(pdMS_TO_TICKS(50)); continue;
        }
        if(!client_.connected()) {
            connected_.store(false);
            const uint32_t now=millis();
            if(first || uint32_t(now-lastAttempt)>=Config::Timing::MQTT_RETRY_MS) {
                first=false;lastAttempt=now;
                if(!connectBroker()) Serial.printf("[MQTT] Genforsoger senere, status %d.\n",client_.state());
            }
        } else {
            client_.loop();
            Message message;
            for(unsigned i=0;i<2 && client_.connected() && xQueueReceive(tx_,&message,0)==pdTRUE;++i) {
                // En besked fra en tidligere forbindelse må ikke starte en ny handling.
                if(message.epoch!=epoch() || uint32_t(millis()-message.createdMs)>=message.ttlMs) continue;
                client_.publish((base_+message.suffix).c_str(),message.payload,message.retained);
                // PubSubClient udgiver QoS0. Journalen venter på APP-kvitteringen.
            }
            connected_.store(client_.connected());
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
