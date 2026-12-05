"""MQTT-klient: abonnerer på de aftalte topics og gemmer gyldige beskeder."""
import json
import logging
import threading

from local_api import database, esp32
from local_api.beskeder import KAMERA_RESULTAT, LAAGE_STATUS, LAAS_STATUS, UgyldigBesked, fortolk
from local_api.config import Indstillinger
from local_api.cabinet_control import CAMERA_TOPICS, ESP_TOPICS, Gateway, message

log = logging.getLogger("local_api.mqtt")
ARDUINO_FORBINDELSE = "arduino/forbindelse"
PI_EMNER = (KAMERA_RESULTAT, LAAGE_STATUS, LAAS_STATUS, ARDUINO_FORBINDELSE, "pi/forbindelse")
FYSISKE_EMNER = (LAAGE_STATUS, LAAS_STATUS)


class MqttModtager:
    def __init__(self, ind: Indstillinger):
        import paho.mqtt.client as mqtt

        self.ind = ind
        self.forbundet = False
        self.taeller = {"modtaget": 0, "gemt": 0, "dubletter": 0, "afvist": 0, "fejl": 0}
        self._laas = threading.Lock()
        self._stopper = False
        self.topic_forbindelse = f"{ind.base_topic}/backend/forbindelse"

        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"pi-local-api-{ind.skab}")
        if ind.mqtt_brugernavn:
            c.username_pw_set(ind.mqtt_brugernavn, ind.mqtt_adgangskode)
        if ind.mqtt_tls:
            c.tls_set(ca_certs=ind.mqtt_ca_cert)
        # Last Will: brokeren melder 'offline', hvis tjenesten forsvinder uden at sige farvel.
        c.will_set(self.topic_forbindelse, "offline", qos=1, retain=True)
        c.on_connect = self._paa_forbindelse
        c.on_disconnect = self._paa_afbrydelse
        c.on_message = self._paa_besked
        self.client = c
        self.gateway = Gateway(ind, c.publish) if ind.cabinet_control else None

    def _tael(self, navn: str) -> None:
        with self._laas:
            self.taeller[navn] += 1

    def _paa_forbindelse(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            log.error("Broker afviste forbindelsen: %s", reason_code)
            return
        self.forbundet = True
        if self.gateway:
            self.gateway.connection(True)
        log.info("Forbundet til %s:%s", self.ind.mqtt_host, self.ind.mqtt_port)
        # Abonnér ved hver forbindelse, så det også sker efter genforbindelse.
        client.subscribe(
            [(f"{self.ind.base_topic}/{emne}", 1) for emne in PI_EMNER]
            + [(f"{self.ind.esp32_topic}/{emne}", 1) for emne in esp32.EMNER]
        )
        if self.gateway:
            client.subscribe([(f"{self.ind.base_topic}/{emne}", 1) for emne in CAMERA_TOPICS]
                             + [(f"{self.ind.esp32_topic}/{emne}", 1) for emne in ESP_TOPICS])
        client.publish(self.topic_forbindelse, "online", qos=1, retain=True)

    def _paa_afbrydelse(self, client, userdata, flags, reason_code, properties):
        self.forbundet = False
        if self.gateway:
            self.gateway.connection(False)
        if not self._stopper:
            log.warning("Mistede forbindelsen (%s), prøver igen", reason_code)

    def _paa_besked(self, client, userdata, msg):
        self._tael("modtaget")
        try:
            if msg.topic.startswith(f"{self.ind.esp32_topic}/"):
                emne = msg.topic.removeprefix(f"{self.ind.esp32_topic}/")
                ny = self._esp32_besked(client, emne, msg)
            else:
                emne = msg.topic.removeprefix(f"{self.ind.base_topic}/")
                if self.gateway and emne in CAMERA_TOPICS and msg.topic == f"{self.ind.base_topic}/{emne}":
                    self.gateway.enqueue(emne, message(msg.payload), msg.retain)
                    return
                if emne not in PI_EMNER or msg.topic != f"{self.ind.base_topic}/{emne}":
                    raise UgyldigBesked("Ukendt emne")
                if msg.retain and emne in (*FYSISKE_EMNER, ARDUINO_FORBINDELSE):
                    self._tael("dubletter")
                    return
                ny = database.gem(
                    self.ind.db_sti, self.ind.skab, fortolk(emne, msg.payload),
                    forny_efter=60 if emne in (*FYSISKE_EMNER, ARDUINO_FORBINDELSE) else None,
                    forny_efter_status=emne == LAAS_STATUS,
                )
        except UgyldigBesked as fejl:
            self._tael("afvist")
            log.warning("Afvist besked på %s: %s", msg.topic, fejl)
            return
        except Exception:
            self._tael("fejl")
            log.exception("Kunne ikke gemme besked fra %s", msg.topic)
            return
        self._tael("gemt" if ny else "dubletter")
        log.info("%s %s", "Gemt" if ny else "Uændret/dublet", msg.topic)

    def _esp32_besked(self, client, emne: str, msg) -> bool:
        # MQTT 3.1.1 rydder RETAIN ved live-levering. SmartLocker V3 kan
        # derfor publicere retained, uden at vi behandler brokerens replay som ny.
        if emne in ("state", "climate") and msg.retain:
            return False
        if self.gateway and emne in ESP_TOPICS:
            return self.gateway.enqueue(emne, message(msg.payload), msg.retain)
        data = esp32.fortolk(emne, msg.payload, self.ind.esp32_locker_id)
        if self.gateway and emne in ("state", "status"):
            self.gateway.observe(emne, data)
        if emne == "climate":
            return database.gem(self.ind.db_sti, self.ind.skab,
                                esp32.klimaobservation(data, self.ind.skab), forny_efter=25)
        if emne != "event":
            return database.gem(
                self.ind.db_sti, self.ind.skab, esp32.observation(emne, data),
                forny_efter=60 if emne == "state" else None,
                forny_efter_status=emne == "state",
            )
        if msg.retain:
            raise UgyldigBesked("ESP32-hændelser må ikke være retained")
        try:
            ny = database.journalfoer_esp32(self.ind.db_sti, self.ind.skab, data)
        except ValueError as fejl:
            raise UgyldigBesked(str(fejl)) from fejl
        if self.gateway:
            self.gateway.enqueue("event", data)
        elif data["type"] != "session_confirmed":
            svar = {felt: data[felt] for felt in ("schema", "locker_id", "boot_id", "event_id")}
            svar.update(stored=True, committed=False, cloud_synced=False)
            client.publish(f"{self.ind.esp32_topic}/event/ack", json.dumps(svar), qos=1, retain=False)
        return ny

    def start(self) -> None:
        if self.gateway:
            self.gateway.start()
        self.client.connect_async(self.ind.mqtt_host, self.ind.mqtt_port, keepalive=30)
        self.client.loop_start()  # baggrundstråd, genforbinder selv

    def stop(self) -> None:
        self._stopper = True
        if self.gateway:
            self.gateway.connection(False)
            self.gateway.stop()
        if self.forbundet:
            # Pæn nedlukning: meld selv 'offline' (Last Will bruges kun ved nedbrud).
            self.client.publish(self.topic_forbindelse, "offline", qos=1, retain=True).wait_for_publish(timeout=2)
        self.client.loop_stop()
        self.client.disconnect()

    def status(self) -> dict:
        with self._laas:
            return {"forbundet": self.forbundet, **self.taeller}
