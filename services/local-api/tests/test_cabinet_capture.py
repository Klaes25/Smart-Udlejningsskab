"""Kameraets 'klar'-signal pauser, mens det tager og klassificerer et billede."""
import json
import time
from types import SimpleNamespace

from local_api.cabinet_control import Gateway

BASE = {"schema": 3, "locker_id": "01", "boot_id": "a" * 32}
SESSION, CAPTURE = "c" * 32, "e" * 32
SCOPE = {**BASE, "session_id": SESSION, "capture_id": CAPTURE}
REQUEST = {**SCOPE, "light_on": True, "door_closed": True, "simulated": False}


def gateway(expected="tom"):
    sent = []
    ind = SimpleNamespace(esp32_locker_id="01", esp32_topic="locker/01", base_topic="udlaansskab/skab1")
    g = Gateway(ind, lambda topic, payload, **_: sent.append((topic, json.loads(payload))),
                request=lambda body: {"capture_id": CAPTURE, "expected": expected})
    g.connection(True)
    g.observe("status", {**BASE, "online": True})
    g.observe("state", {**BASE, "phase": "awaiting_capture", "journal_count": 0, "uptime_ms": 1,
                        "session_id": SESSION, "capture_id": CAPTURE, "door_closed": True, "light_on": True})
    g.enqueue("kamera/skab/klar", {"ready": True, "labels": ["tom", "usb_stik"]})
    return g, sent


def capture_request(g):
    g.handle(g.epoch, time.monotonic(), "capture/request", REQUEST)


def topics(sent):
    return [topic for topic, _ in sent]


def test_retry_while_camera_is_busy_is_not_rejected():
    g, sent = gateway()
    capture_request(g)
    assert topics(sent) == ["udlaansskab/skab1/kamera/skab/anmodning"]
    g.camera_at -= 7  # Kameraet har ikke sendt 'klar', mens det tog billedet.
    capture_request(g)  # ESP32 gentager anmodningen hvert 1,5 s.
    assert "locker/01/capture/done" not in topics(sent)


def test_first_request_without_fresh_camera_is_rejected():
    g, sent = gateway()
    g.camera_at -= 7
    capture_request(g)
    assert sent == [("locker/01/capture/done", {**SCOPE, "ok": False})]


def test_new_capture_needs_fresh_camera_even_after_an_earlier_one():
    g, sent = gateway()
    capture_request(g)
    g.awaiting = {**SCOPE, "capture_id": "f" * 32}  # En tidligere, anden optagelse.
    g.camera_at -= 7
    capture_request(g)
    assert sent[-1] == ("locker/01/capture/done", {**SCOPE, "ok": False})


def test_unknown_expected_class_is_rejected():
    g, sent = gateway(expected="raspberry_pi_3b")
    capture_request(g)
    assert sent == [("locker/01/capture/done", {**SCOPE, "ok": False})]
