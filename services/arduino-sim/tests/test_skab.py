from datetime import datetime, timedelta, timezone
import json

import pytest

from arduino_sim.skab import Afvist, Skab

NU = datetime(2026, 11, 26, 10, 0, tzinfo=timezone.utc)


def kommando(kommando="aabn", kommando_id="k1", tidspunkt=NU, **ekstra) -> bytes:
    data = {"kommando": kommando, "kommando_id": kommando_id, **ekstra}
    if tidspunkt is not None:
        data["tidspunkt"] = tidspunkt.isoformat() if isinstance(tidspunkt, datetime) else tidspunkt
    return json.dumps(data).encode()


def test_starter_lukket_og_laast():
    s = Skab()
    assert s.laage_besked() == {"lukket": True}
    assert s.laas_besked() == {"laast": True}


def test_laage_kan_ikke_aabnes_naar_laast():
    with pytest.raises(Afvist):
        Skab().aabn_laage()


def test_kan_ikke_laase_med_aaben_laage():
    s = Skab()
    s.laas_op()
    s.aabn_laage()
    with pytest.raises(Afvist):
        s.laas()


def test_helt_forloeb():
    s = Skab()
    s.laas_op(); s.aabn_laage(); s.luk_laage(); s.laas()
    assert (s.lukket, s.laast) == (True, True)


def test_gyldig_kommando_laaser_op():
    s = Skab()
    assert s.udfoer_kommando(kommando(), retained=False, nu=NU)["kommando"] == "aabn"
    assert s.laast is False


@pytest.mark.parametrize("payload, retained, grund", [
    (kommando(), True, "Retained"),
    (b"ikke json", False, "JSON"),
    (b"[1]", False, "objekt"),
    (kommando(kommando="eksploder"), False, "kommando skal"),
    (kommando(kommando_id="æøå"), False, "kommando_id"),
    (kommando(tidspunkt=None), False, "tidspunkt mangler"),
    (kommando(tidspunkt="2026-11-26T10:00:00"), False, "tidszone"),
    (kommando(tidspunkt=NU - timedelta(minutes=5)), False, "gammel"),
    (kommando(tidspunkt=NU + timedelta(minutes=5)), False, "fremtiden"),
    (b"x" * 5000, False, "bytes"),
])
def test_ugyldige_kommandoer_afvises(payload, retained, grund):
    s = Skab()
    with pytest.raises(Afvist, match=grund):
        s.udfoer_kommando(payload, retained=retained, nu=NU)
    assert s.laast is True


def test_dublet_udfoeres_ikke_igen():
    s = Skab()
    s.udfoer_kommando(kommando(), retained=False, nu=NU)
    s.laas()
    with pytest.raises(Afvist, match="Dublet"):
        s.udfoer_kommando(kommando(), retained=False, nu=NU)
    assert s.laast is True


def test_laas_kommando_afvises_med_aaben_laage():
    s = Skab()
    s.udfoer_kommando(kommando("aabn", "k1"), retained=False, nu=NU)
    s.aabn_laage()
    with pytest.raises(Afvist, match="åben"):
        s.udfoer_kommando(kommando("laas", "k2"), retained=False, nu=NU)
