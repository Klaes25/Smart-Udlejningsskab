import json
from types import SimpleNamespace
from unittest.mock import Mock

from local_api import database, udbakke
from local_api.config import Indstillinger
from local_api.mqtt_modtager import MqttModtager

HEADER = {"schema": 3, "locker_id": "01", "boot_id": "a" * 32}


def modtag(modtager, client, emne, data, *, retained=False):
    besked = SimpleNamespace(topic=f"locker/01/{emne}", payload=json.dumps(data).encode(), retain=retained)
    modtager._paa_besked(client, None, besked)


def test_esp32_telemetri_bevarer_payload_i_udbakke(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    status = {**HEADER, "online": True}
    state = {**HEADER, "door_known": True, "door_closed": False, "lock_ready": True, "uptime_ms": 100}
    modtag(modtager, client, "status", status, retained=True)
    modtag(modtager, client, "state", state, retained=True)
    modtag(modtager, client, "state", {**state, "locker_id": "02"})
    modtag(modtager, client, "state", state)
    modtag(modtager, client, "state", {**state, "uptime_ms": 5100})
    assert [(r["emne"], r["data"]) for r in udbakke.hent_klar(sti)] == [("status", status), ("state", state)]
    assert modtager.status()["afvist"] == 1
    client.publish.assert_not_called()


def test_genforbindelse_gemmer_foerste_live_laage_og_laas_selv_ved_samme_vaerdi(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    status = {**HEADER, "online": True}
    state = {**HEADER, "door_known": True, "door_closed": True}
    lock = SimpleNamespace(topic="udlaansskab/skab1/laas/status", payload=b'{"laast":true}', retain=False)
    modtag(modtager, client, "status", status)
    modtag(modtager, client, "state", state)
    modtager._paa_besked(client, None, lock)
    modtag(modtager, client, "status", {**status, "online": False})
    modtag(modtager, client, "status", status)
    modtag(modtager, client, "state", state, retained=True)
    modtager._paa_besked(client, None, SimpleNamespace(**{**vars(lock), "retain": True}))
    assert len(udbakke.hent_klar(sti)) == 5

    for _ in range(2):
        modtag(modtager, client, "state", state)
        modtager._paa_besked(client, None, lock)
    assert [r["emne"] for r in udbakke.hent_klar(sti)] == [
        "status", "state", "laas/status", "status", "status", "state", "laas/status",
    ]


def test_esp32_kvitterer_kun_for_gemte_journalhaendelser(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    event = {**HEADER, "event_id": "b" * 32, "sequence": 1, "type": "door_closed"}
    modtag(modtager, client, "event", event)
    modtag(MqttModtager(Indstillinger(db_sti=sti)), client, "event", event)
    modtag(modtager, client, "event", {**event, "sequence": 2})
    modtag(modtager, client, "event", {**event, "event_id": "c" * 32, "type": "session_confirmed"})
    assert client.publish.call_count == 2
    topic, payload = client.publish.call_args.args
    assert topic == "locker/01/event/ack"
    assert json.loads(payload) == {
        **HEADER, "event_id": event["event_id"], "stored": True, "committed": False, "cloud_synced": False,
    }
    assert client.publish.call_args.kwargs == {"qos": 1, "retain": False}
    assert modtager.status()["afvist"] == 1
    assert udbakke.hent_klar(sti) == []
