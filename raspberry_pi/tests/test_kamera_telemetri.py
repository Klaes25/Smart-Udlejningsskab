import json
import sys
from types import SimpleNamespace

def test_kamera_bruger_kun_frisk_laageinformation_og_prioriterer_schema3(monkeypatch):
    # MQTT-callbacken bruger hverken klassifikatoren eller kamerahardware.
    monkeypatch.setitem(sys.modules, "udlaan_ml.classifier", SimpleNamespace(BilledKlassifikator=object))
    from scripts import kamera_service

    nu = 100
    monkeypatch.setattr(kamera_service.time, "monotonic", lambda: nu)
    kamera = kamera_service.KameraTjeneste.__new__(kamera_service.KameraTjeneste)
    kamera.topic_anmodning = "udlaansskab/skab1/kamera/anmodning"
    kamera.topic_legacy_laage = "udlaansskab/skab1/laage/status"
    kamera.topic_esp32_status = "locker/01/status"
    kamera.topic_esp32_state = "locker/01/state"
    kamera.esp32_id = "01"
    kamera._har_schema3 = False
    kamera._online_boot = kamera._laage = None

    def send(topic, data, retained=False):
        kamera._paa_besked(None, None, SimpleNamespace(
            topic=topic, payload=json.dumps(data).encode(), retain=retained))

    send(kamera.topic_legacy_laage, {"lukket": True}, retained=True)
    assert not kamera._laage_er_lukket()
    send(kamera.topic_legacy_laage, {"lukket": True})
    assert kamera._laage_er_lukket()
    nu += 16
    assert not kamera._laage_er_lukket()

    header = {"schema": 3, "locker_id": "01", "boot_id": "a" * 32}
    send(kamera.topic_esp32_status, {**header, "online": True}, retained=True)
    send(kamera.topic_legacy_laage, {"lukket": True})
    assert not kamera._laage_er_lukket()
    send(kamera.topic_esp32_state, {**header, "door_known": True, "door_closed": True})
    assert kamera._laage_er_lukket()
    send(kamera.topic_esp32_status, {**header, "online": False})
    assert not kamera._laage_er_lukket()
