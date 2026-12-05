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


def test_klima_afviser_retained_manipulerede_og_forkerte_beskeder(tmp_path):
    from datetime import datetime, timezone

    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    klima = {**HEADER, "temp_c": 22.4, "humidity_pct": 43, "sample_uptime_ms": 1,
             "sample_unix_s": int(datetime.now(timezone.utc).timestamp())}
    modtag(modtager, client, "climate", klima, retained=True)
    for patch in ({"temp_c": True}, {"temp_c": float("nan")}, {"temp_c": float("inf")}, {"temp_c": -40.1},
                  {"temp_c": 80.1}, {"humidity_pct": "43"}, {"humidity_pct": -1}, {"humidity_pct": 101},
                  {"locker_id": "02"}, {"skab": "andet"}, {"sample_uptime_ms": -1},
                  {"sample_unix_s": klima["sample_unix_s"] - 61}):
        modtag(modtager, client, "climate", {**klima, **patch})
    assert modtager.status()["afvist"] == 12
    assert udbakke.hent_klar(sti) == []
    modtag(modtager, client, "climate", klima)
    # Selv efter procesgenstart skal samme måling have samme identitet.
    modtag(MqttModtager(Indstillinger(db_sti=sti)), client, "climate", {**klima, "temp_c": 30})
    raekker = udbakke.hent_klar(sti)
    assert len(raekker) == 1
    assert raekker[0]["data"] == klima


def test_smartlocker_v3_uden_utc_modtages_live_og_bevarer_identitet(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    klima = {**HEADER, "temp_c": 22.4, "humidity_pct": 43, "sample_uptime_ms": 31_411}
    modtag(modtager, client, "climate", klima, retained=True)
    assert udbakke.hent_klar(sti) == []
    modtag(modtager, client, "climate", klima)
    modtag(modtager, client, "climate", klima)
    modtager._paa_besked(client, None, SimpleNamespace(
        topic="locker/01/climate", retain=False,
        payload=json.dumps(klima).encode().replace(b'"temp_c":', b'"temp_c": 80, "temp_c":', 1),
    ))
    [raekke] = udbakke.hent_klar(sti)
    assert raekke["data"] == klima
    assert modtager.status()["afvist"] == 1


def test_aeldre_mqtt_aftale_videresender_kun_live_sensordata_fra_eget_skab(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    modtager = MqttModtager(Indstillinger(db_sti=sti))
    client = Mock()
    door = SimpleNamespace(topic="udlaansskab/skab1/laage/status", payload=b'{"lukket":true}', retain=True)
    link = SimpleNamespace(topic="udlaansskab/skab1/arduino/forbindelse", payload=b'online', retain=True)
    for msg in (door, link):
        modtager._paa_besked(client, None, msg)
    assert udbakke.hent_klar(sti) == []
    modtager._paa_besked(client, None, SimpleNamespace(
        topic="udlaansskab/skab2/laage/status", payload=door.payload, retain=False))
    for msg in (link, door):
        msg.retain = False
        modtager._paa_besked(client, None, msg)
    assert [r["emne"] for r in udbakke.hent_klar(sti)] == ["arduino/forbindelse", "laage/status"]
    assert modtager.status()["afvist"] == 1
