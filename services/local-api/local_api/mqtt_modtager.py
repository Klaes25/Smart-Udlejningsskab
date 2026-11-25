"""MQTT-klient: abonnerer på de aftalte topics og gemmer gyldige beskeder."""
import logging
import threading

from local_api import database
from local_api.beskeder import EMNER, UgyldigBesked, fortolk
from local_api.config import Indstillinger

log = logging.getLogger("local_api.mqtt")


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

    def _tael(self, navn: str) -> None:
        with self._laas:
            self.taeller[navn] += 1

    def _paa_forbindelse(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            log.error("Broker afviste forbindelsen: %s", reason_code)
            return
        self.forbundet = True
        log.info("Forbundet til %s:%s", self.ind.mqtt_host, self.ind.mqtt_port)
        # Abonnér ved hver forbindelse, så det også sker efter genforbindelse.
        client.subscribe([(f"{self.ind.base_topic}/{emne}", 1) for emne in EMNER])
        client.publish(self.topic_forbindelse, "online", qos=1, retain=True)

    def _paa_afbrydelse(self, client, userdata, flags, reason_code, properties):
        self.forbundet = False
        if not self._stopper:
            log.warning("Mistede forbindelsen (%s), prøver igen", reason_code)

    def _paa_besked(self, client, userdata, msg):
        self._tael("modtaget")
        emne = msg.topic.removeprefix(f"{self.ind.base_topic}/")
        try:
            obs = fortolk(emne, msg.payload)
        except UgyldigBesked as fejl:
            self._tael("afvist")
            log.warning("Afvist besked på %s: %s", msg.topic, fejl)
            return
        try:
            ny = database.gem(self.ind.db_sti, self.ind.skab, obs)
        except Exception:
            self._tael("fejl")
            log.exception("Kunne ikke gemme besked fra %s", msg.topic)
            return
        self._tael("gemt" if ny else "dubletter")
        log.info("%s %s", "Gemt" if ny else "Uændret/dublet", msg.topic)

    def start(self) -> None:
        self.client.connect_async(self.ind.mqtt_host, self.ind.mqtt_port, keepalive=30)
        self.client.loop_start()  # baggrundstråd, genforbinder selv

    def stop(self) -> None:
        self._stopper = True
        if self.forbundet:
            # Pæn nedlukning: meld selv 'offline' (Last Will bruges kun ved nedbrud).
            self.client.publish(self.topic_forbindelse, "offline", qos=1, retain=True).wait_for_publish(timeout=2)
        self.client.loop_stop()
        self.client.disconnect()

    def status(self) -> dict:
        with self._laas:
            return {"forbundet": self.forbundet, **self.taeller}
