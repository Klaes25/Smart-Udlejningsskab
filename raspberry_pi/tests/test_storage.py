import sqlite3
import pytest
from udlaan_ml.workflow import registrer_aflevering
from udlaan_ml.database import hent_seneste
from udlaan_ml.decision import GODKENDT, AFVENTER_KONTROL


def test_f11_kan_kun_kaldes_gennemfoert_efter_lokal_lagring(tmp_path):
    db = tmp_path / "test.sqlite"
    event = registrer_aflevering(db, forventet_type="raspberry_pi", genkendt_type="raspberry_pi",
                                sikkerhed=0.95, laage_lukket=True)
    assert event.status == GODKENDT
    rows = hent_seneste(db)
    assert len(rows) == 1
    assert rows[0]["event_id"] == event.event_id
    assert rows[0]["status"] == GODKENDT


def test_f12_usikker_aflevering_gemmes_med_afventer_kontrol(tmp_path):
    db = tmp_path / "test.sqlite"
    event = registrer_aflevering(db, forventet_type="raspberry_pi", genkendt_type="arduino",
                                sikkerhed=0.95, laage_lukket=True)
    assert event.status == AFVENTER_KONTROL
    assert hent_seneste(db)[0]["status"] == AFVENTER_KONTROL


def test_lokal_lagringsfejl_maa_ikke_give_godkendt_svar(tmp_path):
    # En fil på DB-stien, som ikke er SQLite, kan ikke åbnes som database.
    db = tmp_path / "ikke_sqlite.db"
    db.write_text("ikke en database", encoding="utf-8")
    with pytest.raises(sqlite3.DatabaseError):
        registrer_aflevering(db, forventet_type="raspberry_pi", genkendt_type="raspberry_pi",
                            sikkerhed=0.99, laage_lukket=True)
