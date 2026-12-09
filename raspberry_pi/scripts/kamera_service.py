#!/usr/bin/env python3
"""Kameratjeneste: lytter på MQTT og kontrollerer afleveringer.

Flow (se MQTT-aftalen):
  locker/<id>/status og /state -> forbindelsen og den aktuelle lågestatus
  kamera/anmodning  (backend -> Pi)              -> tag billede, kør model, gem lokalt
  kamera/resultat   (Pi -> backend)              <- svar med samme anmodning_id
  pi/forbindelse    (Pi -> alle, retained)       <- "online"/"offline" (Last Will)

Start på Pi'en:
  .venv/bin/python -m scripts.kamera_service --lens-position 5.9
Test uden kamera:
  .venv/bin/python -m scripts.kamera_service --test-billede dataset/test/usb_stik/1.jpg
"""
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
import argparse
import json
import logging
import os
import re
import queue
import shutil
import signal
import time

from udlaan_ml.anmodning import (
    UgyldigAnmodning, fejlsvar, fortolk_anmodning, fortolk_esp32, fortolk_laage_status,
)
from udlaan_ml.cabinet_capture import SCOPE, before_request, capture, capture_before, capture_request
from udlaan_ml.classifier import BilledKlassifikator
from udlaan_ml.training_capture import TrainingCapture
from udlaan_ml.workflow import registrer_aflevering

log = logging.getLogger("kamera_service")
LOKALE_VAERTER = {"127.0.0.1", "localhost", "::1"}


class KameraTjeneste:
    def __init__(self, args):
        self.args = args
        base = f"udlaansskab/{args.skab}"
        self.topic_legacy_laage = f"{base}/laage/status"
        self.topic_anmodning = f"{base}/kamera/anmodning"
        self.topic_resultat = f"{base}/kamera/resultat"
        self.topic_skabsanmodning = f"{base}/kamera/skab/anmodning"
        self.topic_skabsresultat = f"{base}/kamera/skab/resultat"
        self.topic_skabsklar = f"{base}/kamera/skab/klar"
        self.esp32_id = os.getenv("ESP32_LOCKER_ID", "01")
        if not re.fullmatch(r"[a-z0-9_]{1,32}", self.esp32_id):
            raise ValueError("Ugyldigt ESP32_LOCKER_ID")
        self.topic_esp32_status = f"locker/{self.esp32_id}/status"
        self.topic_esp32_state = f"locker/{self.esp32_id}/state"
        self.topic_forbindelse = f"{base}/pi/forbindelse"

        self.model = BilledKlassifikator(args.model, args.labels)
        log.info("Model indlæst. Klasser: %s", self.model.labels)

        if args.test_billede:
            self.kamera = None
            log.warning("TESTTILSTAND: bruger %s i stedet for kameraet", args.test_billede)
        else:
            from udlaan_ml.kamera import Kamera
            self.kamera = Kamera(lens_position=args.lens_position)
            log.info("Kamera klar (fokus: %s)",
                     "autofokus" if args.lens_position is None else f"låst {args.lens_position}")

        self._har_schema3 = False
        self._online_boot: str | None = None
        self._laage: tuple[bool, float] | None = None
        # Anmodninger fra MQTT-tråden behandles i hovedtråden (kamera og model er langsomme).
        self.koe: queue.Queue = queue.Queue(maxsize=32)
        self._skabstilstand = None
        # QoS 1 kan levere samme besked to gange. Gentagne id'er får det gemte svar igen,
        # så samme aflevering ikke registreres to gange i databasen.
        self.tidligere_svar: OrderedDict[str, dict] = OrderedDict()
        # En fejl i den valgfrie træningskonfiguration må ikke stoppe afleveringskontrol.
        try:
            self.training = TrainingCapture.from_env()
        except (OSError, ValueError):
            log.warning("AI-træning er ikke startet: kontrollér central HTTPS-konfiguration")
            self.training = None
        self.stopper = False
        self.client = self._lav_mqtt_klient()

    # ---------- MQTT ----------
    def _lav_mqtt_klient(self):
        import paho.mqtt.client as mqtt
        a = self.args
        if a.host not in LOKALE_VAERTER and os.getenv("MQTT_TLS") != "1":
            raise SystemExit("Ekstern MQTT-broker kræver MQTT_TLS=1 (ukrypteret kun lokalt)")
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"pi-kamera-{a.skab}")
        if os.getenv("MQTT_USERNAME"):
            client.username_pw_set(os.getenv("MQTT_USERNAME"), os.getenv("MQTT_PASSWORD"))
        if os.getenv("MQTT_TLS") == "1":
            client.tls_set(ca_certs=os.getenv("MQTT_CA_CERT") or None)
        # Last Will: brokeren melder selv 'offline', hvis Pi'en forsvinder uden at sige farvel.
        client.will_set(self.topic_forbindelse, "offline", qos=1, retain=True)
        client.on_connect = self._paa_forbindelse
        client.on_message = self._paa_besked
        client.on_disconnect = self._paa_afbrydelse
        return client

    def _paa_afbrydelse(self, client, userdata, flags, reason_code, properties):
        self._laage = self._online_boot = None
        self._skabstilstand = None
        if not self.stopper:  # ved pæn nedlukning er afbrydelsen forventet
            log.warning("Mistede forbindelse (%s) – prøver igen", reason_code)

    def _paa_forbindelse(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            log.error("Broker afviste forbindelsen: %s", reason_code)
            return
        log.info("Forbundet til broker %s:%s", self.args.host, self.args.port)
        # Abonnér her (ikke kun ved start), så det også sker efter en genforbindelse.
        client.subscribe([(self.topic_anmodning, 1), (self.topic_esp32_status, 1),
                          (self.topic_esp32_state, 1), (self.topic_legacy_laage, 1), (self.topic_skabsanmodning, 1)])
        client.publish(self.topic_forbindelse, "online", qos=1, retain=True)

    def _paa_besked(self, client, userdata, msg):
        # Kører i MQTT-tråden: kun hurtigt arbejde her.
        if msg.topic in (self.topic_anmodning, getattr(self, "topic_skabsanmodning", None)):
            if not msg.retain:
                try:
                    self.koe.put_nowait((msg.topic, msg.payload))
                except queue.Full:
                    log.warning("Kamerakø fuld")
        elif msg.topic == self.topic_esp32_status:
            data = fortolk_esp32(msg.payload, self.esp32_id)
            if data and type(data.get("online")) is bool:
                if not self._har_schema3:
                    self._laage = None
                self._har_schema3 = True
            boot = data["boot_id"] if data and data.get("online") is True else None
            if boot != self._online_boot or boot is None:
                self._laage = None
                self._skabstilstand = None
            self._online_boot = boot
        elif msg.topic == self.topic_esp32_state and not msg.retain:
            data = fortolk_esp32(msg.payload, self.esp32_id)
            if (data and data["boot_id"] == self._online_boot and data.get("door_known") is True
                    and type(data.get("door_closed")) is bool):
                self._laage = (data["door_closed"], time.monotonic())
                self._skabstilstand = (data, time.monotonic())
            else:
                self._laage = None
                self._skabstilstand = None
        elif msg.topic == self.topic_legacy_laage and not self._har_schema3 and not msg.retain:
            lukket = fortolk_laage_status(msg.payload)
            self._laage = (lukket, time.monotonic()) if lukket is not None else None

    def _laage_er_lukket(self) -> bool:
        maaling = self._laage
        return bool(maaling and maaling[0] and time.monotonic() - maaling[1] <= 15)

    def _send_resultat(self, svar: dict):
        tekst = json.dumps(svar, ensure_ascii=False)
        info = self.client.publish(self.topic_resultat, tekst, qos=1, retain=False)
        info.wait_for_publish(timeout=5)
        log.info("Sendt %s: %s", self.topic_resultat, tekst)

    # ---------- Behandling ----------
    def behandl(self, payload: bytes):
        try:
            anmodning = fortolk_anmodning(payload, self.model.labels)
        except UgyldigAnmodning as fejl:
            log.warning("Ugyldig anmodning: %s", fejl)
            if fejl.anmodning_id:  # uden id kan backenden ikke koble svaret til noget
                self._send_resultat(fejlsvar(fejl.anmodning_id, str(fejl)))
            return

        if anmodning.anmodning_id in self.tidligere_svar:
            log.info("Gentaget anmodning %s – sender tidligere svar", anmodning.anmodning_id)
            self._send_resultat(self.tidligere_svar[anmodning.anmodning_id])
            return

        try:
            svar = self._kontroller(anmodning)
        except Exception as exc:  # kamera/model/database fejlede – aldrig en godkendelse
            log.exception("Kontrol fejlede")
            svar = fejlsvar(anmodning.anmodning_id, f"Intern fejl: {exc}")

        self.tidligere_svar[anmodning.anmodning_id] = svar
        while len(self.tidligere_svar) > 200:
            self.tidligere_svar.popitem(last=False)
        self._send_resultat(svar)

    def _kontroller(self, anmodning) -> dict:
        tidspunkt = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
        sti = self.args.billede_mappe / f"{tidspunkt}_{anmodning.anmodning_id}.jpg"

        t0 = time.perf_counter()
        if self.kamera:
            self.kamera.tag_billede(sti)
        else:
            sti.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.args.test_billede, sti)
        t1 = time.perf_counter()
        forudsigelse = self.model.forudsig(sti)
        t2 = time.perf_counter()

        haendelse = registrer_aflevering(
            self.args.db,
            forventet_type=anmodning.forventet_type,
            genkendt_type=forudsigelse.label,
            sikkerhed=forudsigelse.score,
            laage_lukket=self._laage_er_lukket(),
            graense=self.args.threshold,
        )
        svar = haendelse.som_dict()
        svar.update({
            "anmodning_id": anmodning.anmodning_id,
            "udlaan_id": anmodning.udlaan_id,
            "billede": sti.name,
            "billede_ms": round((t1 - t0) * 1000),
            "inference_ms": round((t2 - t1) * 1000),
        })
        return svar

    def _behandl_foerbillede(self, data):
        def still_current():
            latest = self._skabstilstand
            if not latest or time.monotonic() - latest[1] > 4:
                return False
            state = latest[0]
            return (state.get("boot_id") == data["boot_id"] and state.get("phase") == "idle"
                    and state.get("pending_request_id") == data["capture_id"]
                    and state.get("door_known") is True and state.get("door_closed") is True
                    and state.get("light_on") is True and state.get("simulated") is False)

        if not still_current():
            return
        try:
            result = capture_before(self.args.billede_mappe / "skab-v3" / "before", self.kamera, data, still_current)
        except Exception:
            log.exception("Førbillede kunne ikke gemmes")
            result = {**{key: data[key] for key in (*SCOPE, "stage")}, "ok": False}
        self.client.publish(self.topic_skabsresultat, json.dumps(result), qos=0, retain=False)

    def _behandl_skab(self, payload):
        before = before_request(payload, self.esp32_id)
        if before:
            self._behandl_foerbillede(before)
            return
        data = capture_request(payload, self.esp32_id, self.model.labels)
        if not data:
            return

        def still_current():
            latest = self._skabstilstand
            if not latest or time.monotonic() - latest[1] > 8:
                return False
            state = latest[0]
            return (state.get("phase") == "awaiting_capture" and state.get("door_closed") is True
                    and state.get("light_on") is True and all(state.get(key) == data[key] for key in SCOPE))

        # State and request are different MQTT packets. Wait for the ESP32's next
        # retry if its state has not reached this subscriber yet.
        if not still_current():
            return
        try:
            result = capture(self.args.billede_mappe / "skab-v3", self.kamera, self.model, data,
                             still_current, self.args.threshold)
        except Exception:
            log.exception("Skabsbillede kunne ikke gemmes eller klassificeres")
            result = {**{key: data[key] for key in SCOPE}, "ok": False}
        self.client.publish(self.topic_skabsresultat, json.dumps(result), qos=0, retain=False)

    def _verification_pending(self):
        return not self.koe.empty()

    # ---------- Hovedløkke ----------
    def koer(self):
        stop = False

        def afslut(*_):
            nonlocal stop
            stop = True
        signal.signal(signal.SIGTERM, afslut)
        signal.signal(signal.SIGINT, afslut)

        self.client.connect_async(self.args.host, self.args.port, keepalive=30)
        self.client.loop_start()  # MQTT kører i baggrundstråd og genforbinder selv
        log.info("Lytter på %s (stop med Ctrl+C)", self.topic_anmodning)
        if self.training:
            self.training.start()
        try:
            last_ready = 0.0
            while not stop:
                if self.kamera and time.monotonic() - last_ready >= 2:
                    self.client.publish(self.topic_skabsklar, json.dumps({"ready": True, "labels": self.model.labels}),
                                        qos=0, retain=False)
                    last_ready = time.monotonic()
                try:
                    topic, payload = self.koe.get(timeout=0.5)
                except queue.Empty:
                    if self.training:
                        self.training.capture_if_waiting(self.kamera, self._verification_pending, self.args.test_billede)
                    continue
                if topic == self.topic_skabsanmodning:
                    self._behandl_skab(payload)
                else:
                    self.behandl(payload)
        finally:
            log.info("Stopper …")
            self.stopper = True
            if self.training:
                self.training.stop()
            # Pæn nedlukning: meld selv 'offline' (Last Will bruges kun ved nedbrud).
            self.client.publish(self.topic_forbindelse, "offline", qos=1, retain=True).wait_for_publish(timeout=2)
            self.client.loop_stop()
            self.client.disconnect()
            if self.kamera:
                self.kamera.luk()


def main():
    p = argparse.ArgumentParser(description="MQTT-kameratjeneste til afleveringskontrol")
    p.add_argument("--host", default="localhost", help="MQTT-broker (standard: localhost)")
    p.add_argument("--port", type=int, default=1883)
    p.add_argument("--skab", default="skab1", help="Skabets id i topic'et")
    p.add_argument("--model", type=Path, default=Path("models/udlaan_model.tflite"))
    p.add_argument("--labels", type=Path, default=Path("models/labels.txt"))
    p.add_argument("--db", type=Path, default=Path("data/udlaan.db"))
    p.add_argument("--threshold", type=float, default=0.85)
    p.add_argument("--lens-position", type=float, default=None,
                   help="Låst fokus i dioptrier (1/afstand i m). Udelades: autofokus")
    p.add_argument("--billede-mappe", type=Path, default=Path("billeder/afleveringer"))
    p.add_argument("--test-billede", type=Path,
                   help="Brug denne fil i stedet for kameraet (test uden hardware)")
    args = p.parse_args()
    if args.test_billede and not args.test_billede.is_file():
        raise SystemExit(f"Testbillede findes ikke: {args.test_billede}")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    KameraTjeneste(args).koer()


if __name__ == "__main__":
    main()
