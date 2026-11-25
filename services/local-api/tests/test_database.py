import json

import pytest

from local_api import database
from local_api.beskeder import fortolk


@pytest.fixture
def db(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    return sti


def b(data) -> bytes:
    return json.dumps(data).encode()


def test_kamera_dublet_gemmes_kun_een_gang(db):
    obs = fortolk("kamera/resultat", b({"anmodning_id": "a1", "status": "GODKENDT", "event_id": "e1"}))
    assert database.gem(db, "skab1", obs) is True
    assert database.gem(db, "skab1", obs) is False  # QoS 1 kan levere samme besked igen
    assert len(database.hent_haendelser(db)) == 1


def test_tilstand_gemmes_kun_ved_aendring(db):
    lukket = fortolk("laage/status", b({"lukket": True}))
    aaben = fortolk("laage/status", b({"lukket": False}))
    assert database.gem(db, "skab1", lukket) is True
    assert database.gem(db, "skab1", lukket) is False  # retained besked ved genforbindelse
    assert database.gem(db, "skab1", aaben) is True
    assert database.hent_tilstand(db, "skab1")["laage/status"]["vaerdi"] == "aaben"
    assert [h["data"] for h in database.hent_haendelser(db)] == [{"lukket": False}, {"lukket": True}]


def test_tilstand_er_pr_skab(db):
    database.gem(db, "skab1", fortolk("laage/status", b({"lukket": True})))
    assert database.gem(db, "skab2", fortolk("laage/status", b({"lukket": True}))) is True
    assert database.hent_tilstand(db, "skab3") == {}


def test_haendelser_nyeste_foerst_og_begraenset(db):
    for i in range(5):
        database.gem(db, "skab1", fortolk("kamera/resultat", b({"anmodning_id": f"a{i}", "status": "FEJL"})))
    res = database.hent_haendelser(db, antal=2)
    assert [h["data"]["anmodning_id"] for h in res] == ["a4", "a3"]
    assert res[0]["videresendt"] is False


def test_database_overlever_genstart(tmp_path):
    sti = tmp_path / "x.db"
    database.opret(sti)
    database.gem(sti, "skab1", fortolk("pi/forbindelse", b"online"))
    database.opret(sti)  # ny opstart må ikke slette data
    assert database.gem(sti, "skab1", fortolk("pi/forbindelse", b"online")) is False
