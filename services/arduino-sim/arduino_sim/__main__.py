"""Arduino-simulation: opfører sig som skabets mikrocontroller på MQTT.

Publicerer (under udlaansskab/<skab>/, QoS 1, retained):
  laage/status         {"lukket": true/false}
  laas/status          {"laast": true/false}
  arduino/forbindelse  "online" / "offline" (Last Will ved nedbrud)
Lytter på:
  laas/kommando        forslag til format, se arduino_sim/skab.py
Svarer på:
  laas/svar            {"kommando_id", "resultat": "udfoert"/"afvist", "aarsag"} (forslag)

Start:
  .venv/bin/python -m arduino_sim
  .venv/bin/python -m arduino_sim --scenario udlaan
"""
import argparse
import json
import logging
import os
import sys
import threading
import time

from arduino_sim.skab import Afvist, Skab

log = logging.getLogger("arduino_sim")
LOKALE_VAERTER = {"127.0.0.1", "localhost", "::1"}

HJAELP = """Kommandoer:
  aaben     åbn lågen (kun når låsen er låst op)
  luk       luk lågen
  laas      lås låsen (kun når lågen er lukket)
  oplaas    lås op lokalt (som en nøgle, ikke via MQTT)
  status    vis tilstand
  nedbrud   stop brat uden at sige farvel, så brokeren sender Last Will 'offline'
  quit      stop pænt og meld 'offline'
"""

# Forløb set fra skabet (udlån og aflevering ser ens ud for Arduinoen). Oplåsningen sker lokalt her;
# i det rigtige system kommer den som laas/kommando fra backend.
SCENARIER = {
    "udlaan": ["oplaas", "aaben", "luk", "laas"],
    "glemt-luk": ["oplaas", "aaben"],
    "ulovlig": ["aaben", "oplaas", "aaben", "laas"],  # åbne låst låge / låse åben låge
}


class Simulator:
    def __init__(self, args):
        import paho.mqtt.client as mqtt

        self.base = f"udlaansskab/{args.skab}"
        self.skab = Skab()
        self.laas = threading.Lock()
        self.auto_laas = args.auto_laas
        self._timer: threading.Timer | None = None
        self.forbundet = threading.Event()
        self._stopper = False

        if args.host not in LOKALE_VAERTER and os.getenv("MQTT_TLS") != "1":
            raise SystemExit("Ekstern MQTT-broker kræver MQTT_TLS=1 (ukrypteret kun lokalt)")
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"arduino-sim-{args.skab}")
        if os.getenv("MQTT_USERNAME"):
            c.username_pw_set(os.getenv("MQTT_USERNAME"), os.getenv("MQTT_PASSWORD"))
        if os.getenv("MQTT_TLS") == "1":
            c.tls_set(ca_certs=os.getenv("MQTT_CA_CERT") or None)
        c.will_set(self._t("arduino/forbindelse"), "offline", qos=1, retain=True)
        c.on_connect = self._paa_forbindelse
        c.on_disconnect = self._paa_afbrydelse
        c.on_message = self._paa_besked
        self.client = c
        self.host, self.port = args.host, args.port

    def _t(self, emne: str) -> str:
        return f"{self.base}/{emne}"

    # ---------- MQTT ----------
    def _paa_forbindelse(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            log.error("Broker afviste forbindelsen: %s", reason_code)
            return
        log.info("Forbundet til %s:%s som %s", self.host, self.port, self.base)
        client.subscribe(self._t("laas/kommando"), qos=1)
        client.publish(self._t("arduino/forbindelse"), "online", qos=1, retain=True)
        with self.laas:
            self._publicer_tilstand()
        self.forbundet.set()

    def _paa_afbrydelse(self, client, userdata, flags, reason_code, properties):
        self.forbundet.clear()
        if not self._stopper:
            log.warning("Mistede forbindelsen (%s), prøver igen", reason_code)

    def _paa_besked(self, client, userdata, msg):
        if not msg.payload:
            # Tom besked = nogen sletter en retained besked på brokeren. Ikke en kommando.
            log.debug("Ignorerer tom besked på %s", msg.topic)
            return
        with self.laas:
            try:
                k = self.skab.udfoer_kommando(msg.payload, retained=msg.retain)
            except Afvist as fejl:
                log.warning("Afviste kommando: %s", fejl)
                self._svar(_kommando_id(msg.payload), "afvist", str(fejl))
                return
            log.info("Udførte kommando %s (%s)", k["kommando"], k["kommando_id"])
            self._svar(k["kommando_id"], "udfoert", None)
            self._publicer_tilstand()

    def _svar(self, kommando_id, resultat, aarsag):
        self.client.publish(
            self._t("laas/svar"),
            json.dumps({"kommando_id": kommando_id, "resultat": resultat, "aarsag": aarsag}),
            qos=1,
        )

    def _publicer_tilstand(self):
        """Kaldes med self.laas holdt."""
        self.client.publish(self._t("laage/status"), json.dumps(self.skab.laage_besked()), qos=1, retain=True)
        self.client.publish(self._t("laas/status"), json.dumps(self.skab.laas_besked()), qos=1, retain=True)
        self._planlaeg_auto_laas()

    def _planlaeg_auto_laas(self):
        if self._timer:
            self._timer.cancel()
            self._timer = None
        if self.auto_laas > 0 and self.skab.lukket and not self.skab.laast:
            self._timer = threading.Timer(self.auto_laas, self._auto_laas)
            self._timer.daemon = True
            self._timer.start()

    def _auto_laas(self):
        log.info("Auto-lås efter %s s", self.auto_laas)
        self.handling("laas")

    # ---------- handlinger ----------
    def handling(self, navn: str) -> bool:
        metoder = {"aaben": self.skab.aabn_laage, "luk": self.skab.luk_laage,
                   "laas": self.skab.laas, "oplaas": self.skab.laas_op}
        with self.laas:
            try:
                metoder[navn]()
            except Afvist as fejl:
                print(f"  ✗ {fejl}")
                return False
            self._publicer_tilstand()
            print(f"  ✓ {navn}: {self._tilstand_tekst()}")
            return True

    def _tilstand_tekst(self) -> str:
        s = self.skab
        return f"låge {'lukket' if s.lukket else 'ÅBEN'}, lås {'låst' if s.laast else 'LÅST OP'}"

    # ---------- livscyklus ----------
    def start(self):
        self.client.connect_async(self.host, self.port, keepalive=30)
        self.client.loop_start()
        if not self.forbundet.wait(timeout=10):
            log.warning("Ikke forbundet efter 10 s; prøver fortsat i baggrunden")

    def stop(self):
        self._stopper = True
        if self._timer:
            self._timer.cancel()
        if self.forbundet.is_set():
            self.client.publish(self._t("arduino/forbindelse"), "offline", qos=1, retain=True).wait_for_publish(timeout=2)
        self.client.loop_stop()
        self.client.disconnect()

    def nedbrud(self):
        # Ingen DISCONNECT-pakke: brokeren opdager tabt forbindelse og sender Last Will.
        print("  Simulerer nedbrud …", flush=True)
        sys.stdout.flush()
        os._exit(1)


def _kommando_id(payload: bytes):
    try:
        v = json.loads(payload.decode("utf-8")).get("kommando_id")
        return v if isinstance(v, str) and len(v) <= 64 else None
    except Exception:
        return None


def koer_scenario(sim: Simulator, navn: str, pause: float):
    print(f"Scenario '{navn}': {' → '.join(SCENARIER[navn])}")
    for trin in SCENARIER[navn]:
        time.sleep(pause)
        sim.handling(trin)


def interaktiv(sim: Simulator):
    print(HJAELP)
    for linje in sys.stdin:
        cmd = linje.strip().lower()
        if not cmd:
            continue
        if cmd in {"quit", "exit", "q"}:
            return
        if cmd == "status":
            print(f"  {sim._tilstand_tekst()}, MQTT {'forbundet' if sim.forbundet.is_set() else 'IKKE forbundet'}")
        elif cmd == "nedbrud":
            sim.nedbrud()
        elif cmd in {"aaben", "luk", "laas", "oplaas"}:
            sim.handling(cmd)
        else:
            print(HJAELP)


def main(argv=None):
    p = argparse.ArgumentParser(prog="arduino_sim", description="Simulerer skabets Arduino/ESP32 på MQTT.")
    p.add_argument("--host", default=os.getenv("MQTT_HOST", "localhost"))
    p.add_argument("--port", type=int, default=int(os.getenv("MQTT_PORT", "1883")))
    p.add_argument("--skab", default=os.getenv("SKAB", "skab1"))
    p.add_argument("--auto-laas", type=float, default=0,
                   help="lås automatisk efter N sekunder, når lågen er lukket og låst op (0 = fra)")
    p.add_argument("--scenario", choices=sorted(SCENARIER), help="kør et fast forløb ved start")
    p.add_argument("--pause", type=float, default=2.0, help="sekunder mellem trin i scenariet")
    p.add_argument("--afslut", action="store_true", help="stop efter scenariet i stedet for interaktiv tilstand")
    p.add_argument("--debug", action="store_true")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.debug else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")

    sim = Simulator(args)
    sim.start()
    try:
        if args.scenario:
            koer_scenario(sim, args.scenario, args.pause)
        if not args.afslut:
            interaktiv(sim)
    except KeyboardInterrupt:
        pass
    finally:
        sim.stop()


if __name__ == "__main__":
    main()
