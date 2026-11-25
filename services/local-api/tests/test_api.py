import json

from fastapi.testclient import TestClient

from local_api import database
from local_api.app import lav_app
from local_api.beskeder import fortolk
from local_api.config import Indstillinger


def klient(tmp_path) -> tuple[TestClient, Indstillinger]:
    ind = Indstillinger(db_sti=tmp_path / "api.db", start_mqtt=False)
    return TestClient(lav_app(ind)), ind


def test_health_uden_mqtt(tmp_path):
    c, _ = klient(tmp_path)
    with c:
        r = c.get("/health")
    assert r.status_code == 200
    assert r.json()["database"] is True


def test_haendelser_og_tilstand(tmp_path):
    c, ind = klient(tmp_path)
    with c:
        database.gem(ind.db_sti, "skab1", fortolk("laage/status", json.dumps({"lukket": True}).encode()))
        assert c.get("/haendelser").json()[0]["emne"] == "laage/status"
        assert c.get("/tilstand").json()["laage/status"]["vaerdi"] == "lukket"


def test_antal_valideres(tmp_path):
    c, _ = klient(tmp_path)
    with c:
        assert c.get("/haendelser?antal=0").status_code == 422
        assert c.get("/haendelser?antal=501").status_code == 422
        assert c.get("/haendelser?antal=abc").status_code == 422


def test_ekstern_broker_kraever_tls():
    import pytest
    with pytest.raises(ValueError):
        Indstillinger(mqtt_host="10.0.0.5")
    with pytest.raises(ValueError):
        Indstillinger(skab="Skab 1")
