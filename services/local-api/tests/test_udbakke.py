from datetime import datetime, timedelta, timezone
import json
import random
import sqlite3

import pytest

from local_api import database, udbakke
from local_api.beskeder import fortolk
from local_api.udbakke import Kvittering, Videresender

NU = datetime(2026, 11, 26, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def db(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    return sti


def gem_laage(db, lukket: bool):
    database.gem(db, "skab1", fortolk("laage/status", json.dumps({"lukket": lukket}).encode()))


def gem_kamera(db, nr: int):
    data = {"anmodning_id": f"a{nr}", "status": "GODKENDT", "event_id": f"e{nr}"}
    database.gem(db, "skab1", fortolk("kamera/resultat", json.dumps(data).encode()))


def test_nye_haendelser_venter_i_raekkefoelge(db):
    gem_laage(db, True); gem_kamera(db, 1); gem_laage(db, False)
    klar = udbakke.hent_klar(db, nu=NU)
    assert [b["emne"] for b in klar] == ["laage/status", "kamera/resultat", "laage/status"]
    assert len({b["haendelse_uuid"] for b in klar}) == 3
    assert klar[0]["data"] == {"lukket": True} and klar[0]["skab"] == "skab1"
    assert udbakke.status(db)["ventende"] == 3


def test_modtaget_sendes_ikke_igen(db):
    gem_laage(db, True)
    u = udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"]
    udbakke.registrer(db, Kvittering(modtaget={u}), [u], nu=NU)
    assert udbakke.hent_klar(db, nu=NU + timedelta(days=1)) == []
    assert database.hent_haendelser(db)[0]["videresendt"] is True
    assert udbakke.status(db) | {"aeldste_ventende_utc": None} == {
        "ventende": 0, "sendt": 1, "afvist": 0, "med_fejl": 0, "aeldste_ventende_utc": None}


def test_afvist_sendes_ikke_igen_og_aarsag_gemmes(db):
    gem_laage(db, True)
    u = udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"]
    udbakke.registrer(db, Kvittering(afvist={u: "ugyldigt skab"}), [u], nu=NU)
    assert udbakke.hent_klar(db, nu=NU + timedelta(days=1)) == []
    assert udbakke.status(db)["afvist"] == 1
    assert database.hent_haendelser(db)[0]["videresendt"] is False


def test_midlertidig_fejl_venter_stadig_laengere(db):
    gem_laage(db, True)
    u = udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"]
    rnd = random.Random(1)
    udbakke.registrer_fejl(db, [u], "ConnectionError", nu=NU, rnd=rnd)
    assert udbakke.hent_klar(db, nu=NU + timedelta(seconds=3)) == []      # 5 s ±20 %
    assert len(udbakke.hent_klar(db, nu=NU + timedelta(seconds=7))) == 1
    udbakke.registrer_fejl(db, [u], "ConnectionError", nu=NU, rnd=rnd)
    assert udbakke.hent_klar(db, nu=NU + timedelta(seconds=7)) == []      # 10 s ±20 %
    assert len(udbakke.hent_klar(db, nu=NU + timedelta(seconds=13))) == 1
    s = udbakke.status(db)
    assert s["ventende"] == 1 and s["med_fejl"] == 1


def test_ventetid_har_et_loft():
    rnd = random.Random(0)
    assert udbakke.ventetid(1, jitter=0) == 5
    assert udbakke.ventetid(3, jitter=0) == 20
    assert udbakke.ventetid(50, jitter=0) == 900
    assert all(720 <= udbakke.ventetid(50, rnd=rnd) <= 1080 for _ in range(100))


def test_delvis_kvittering(db):
    gem_kamera(db, 1); gem_kamera(db, 2); gem_kamera(db, 3)
    u1, u2, u3 = [b["haendelse_uuid"] for b in udbakke.hent_klar(db, nu=NU)]
    udbakke.registrer(db, Kvittering(modtaget={u1}, afvist={u2: "dublet"}), [u1, u2, u3], nu=NU)
    s = udbakke.status(db)
    assert (s["sendt"], s["afvist"], s["ventende"], s["med_fejl"]) == (1, 1, 1, 1)


def test_ukendt_uuid_i_kvittering_aendrer_intet(db):
    gem_laage(db, True)
    u = udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"]
    udbakke.registrer(db, Kvittering(modtaget={"falsk-uuid", u}), [u], nu=NU)
    assert udbakke.status(db)["sendt"] == 1


def test_uuid_er_fast_og_overlever_genstart(db):
    gem_laage(db, True)
    foer = udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"]
    database.opret(db)  # genstart af tjenesten
    assert udbakke.hent_klar(db, nu=NU)[0]["haendelse_uuid"] == foer


def test_gammel_database_opgraderes(tmp_path):
    sti = tmp_path / "gammel.db"
    with sqlite3.connect(sti) as conn:  # skemaet fra før udbakken
        conn.executescript("""
            CREATE TABLE haendelser (id INTEGER PRIMARY KEY AUTOINCREMENT, haendelse_id TEXT UNIQUE,
              skab TEXT NOT NULL, emne TEXT NOT NULL, data_json TEXT NOT NULL,
              modtaget_utc TEXT NOT NULL, videresendt INTEGER NOT NULL DEFAULT 0);
            INSERT INTO haendelser (skab, emne, data_json, modtaget_utc)
              VALUES ('skab1', 'laage/status', '{"lukket": true}', '2026-11-25T10:00:00+00:00');
        """)
    database.opret(sti)
    klar = udbakke.hent_klar(sti, nu=NU)
    assert len(klar) == 1 and klar[0]["haendelse_uuid"]


def test_ukendt_emne_videresendes_aldrig(db):
    conn = sqlite3.connect(db)
    with conn:
        conn.execute("INSERT INTO haendelser (uuid, skab, emne, data_json, modtaget_utc) "
                     "VALUES ('x', 'skab1', 'laas/kommando', '{}', '2026-11-26T10:00:00+00:00')")
    conn.close()
    with pytest.raises(ValueError, match="må ikke videresendes"):
        udbakke.hent_klar(db, nu=NU)


# ---------- Videresender med falsk modtager ----------

def test_videresender_sender_og_markerer(db):
    gem_laage(db, True); gem_kamera(db, 1)
    modtaget = []

    def send(beskeder):
        modtaget.extend(beskeder)
        return Kvittering(modtaget={b["haendelse_uuid"] for b in beskeder})

    v = Videresender(db, send)
    assert v.koer_een_gang() == 2
    assert v.koer_een_gang() == 0
    assert len(modtaget) == 2 and udbakke.status(db)["sendt"] == 2


def test_videresender_ved_netvaerksfejl_beholdes_alt(db):
    gem_laage(db, True); gem_kamera(db, 1)

    def send(beskeder):
        raise ConnectionError("netværket er nede")

    v = Videresender(db, send)
    assert v.koer_een_gang() == 2
    s = udbakke.status(db)
    assert s["ventende"] == 2 and s["med_fejl"] == 2 and s["sendt"] == 0


def test_internetudfald_og_genforbindelse(db):
    """#25: hændelser under udfald sendes senere med samme uuid og modtagetid."""
    nede = True
    central = {}

    def send(beskeder):
        if nede:
            raise TimeoutError("ingen forbindelse")
        for b in beskeder:
            central.setdefault(b["haendelse_uuid"], b)  # modtageren dedupliker på uuid
        return Kvittering(modtaget={b["haendelse_uuid"] for b in beskeder})

    gem_laage(db, True); gem_laage(db, False)
    foer = {b["haendelse_uuid"]: b["modtaget_utc"] for b in udbakke.hent_klar(db, nu=NU)}
    v = Videresender(db, send)
    v.koer_een_gang()
    assert central == {}
    nede = False
    # Spring ventetiden over i testen ved at nulstille tidspunktet.
    conn = sqlite3.connect(db)
    with conn:
        conn.execute("UPDATE haendelser SET naeste_forsoeg_utc = NULL")
    conn.close()
    v.koer_een_gang()
    assert {u: b["modtaget_utc"] for u, b in central.items()} == foer


def test_health_viser_udbakke(tmp_path):
    from fastapi.testclient import TestClient
    from local_api.app import lav_app
    from local_api.config import Indstillinger

    ind = Indstillinger(db_sti=tmp_path / "api.db", start_mqtt=False)
    with TestClient(lav_app(ind)) as c:
        gem_laage(ind.db_sti, True)
        assert c.get("/health").json()["udbakke"]["ventende"] == 1


def test_heartbeat_er_friske_forsog_uden_gammel_kohistorik(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    set_beskeder = []

    def send(batch):
        set_beskeder.extend(batch)
        if len(set_beskeder) == 1:
            raise ConnectionError("simuleret udfald")
        return udbakke.Kvittering(modtaget={batch[0]["haendelse_uuid"]})

    worker = udbakke.Videresender(sti, send, heartbeat_skab="skab1")
    worker.send_heartbeat()
    worker.send_heartbeat()
    assert [b["emne"] for b in set_beskeder] == ["pi/heartbeat", "pi/heartbeat"]
    assert set_beskeder[0]["haendelse_uuid"] != set_beskeder[1]["haendelse_uuid"]
    assert udbakke.hent_klar(sti) == []


def test_oprydning_bevarer_ventende_telemetri_og_andre_emner(db):
    from local_api.beskeder import Observation

    conn = database._forbind(db)
    try:
        database.gem(db, "skab1", Observation("climate", {"temp_c": 22.4}))
        database.gem(db, "skab1", Observation("state", {"door_closed": True}))
        gem_laage(db, True)
        with conn:
            conn.execute("UPDATE haendelser SET modtaget_utc = ?",
                         ((NU - timedelta(days=8)).isoformat(),))
            conn.execute("UPDATE haendelser SET videresendt = 1 WHERE emne != 'state'")
        assert udbakke.ryd_afsluttet_telemetri(db, NU) == 1
        assert [row["emne"] for row in udbakke.hent_klar(db, nu=NU)] == ["state"]
        assert {row["emne"] for row in database.hent_haendelser(db, 10)} == {"state", "laage/status"}
    finally:
        conn.close()


def test_pi_kan_opdateres_foer_schema3_modtager_uden_at_tabe_klima(db):
    from local_api.beskeder import Observation

    database.gem(db, "skab1", Observation("climate", {"temp_c": 22.4, "humidity_pct": 43}))
    gem_kamera(db, 3)
    udsendt = []

    def send(batch):
        udsendt.extend(b["emne"] for b in batch)
        return Kvittering(modtaget={b["haendelse_uuid"] for b in batch})

    Videresender(db, send, inkluder_schema3=False).koer_een_gang()
    assert udsendt == ["kamera/resultat"]
    assert [b["emne"] for b in udbakke.hent_klar(db)] == ["climate"]
    Videresender(db, send).koer_een_gang()
    assert udsendt == ["kamera/resultat", "climate"]
