import json

import pytest

from local_api.beskeder import MAKS_BYTES, UgyldigBesked, fortolk


def b(data) -> bytes:
    return json.dumps(data).encode()


def test_kamera_resultat_med_event_id():
    obs = fortolk("kamera/resultat", b({"anmodning_id": "a1", "status": "GODKENDT", "event_id": "e-1", "sikkerhed": 0.93}))
    assert obs.haendelse_id == "kamera:e-1"
    assert obs.tilstand is None


def test_fejlsvar_uden_event_id_bruger_anmodning_id():
    obs = fortolk("kamera/resultat", b({"anmodning_id": "a2", "status": "FEJL", "forklaring": "x"}))
    assert obs.haendelse_id == "kamera-anmodning:a2"


@pytest.mark.parametrize("data", [
    {"status": "GODKENDT"},                                     # mangler anmodning_id
    {"anmodning_id": "../x", "status": "GODKENDT"},            # ugyldige tegn
    {"anmodning_id": "a1", "status": "OK"},                     # ukendt status
    {"anmodning_id": "a1", "status": "GODKENDT", "sikkerhed": 1.5},
    {"anmodning_id": "a1", "status": "GODKENDT", "sikkerhed": True},
    {"anmodning_id": "a1", "status": "GODKENDT", "event_id": 7},
])
def test_ugyldigt_kamera_resultat_afvises(data):
    with pytest.raises(UgyldigBesked):
        fortolk("kamera/resultat", b(data))


@pytest.mark.parametrize("payload", [b"ikke json", b"\xff\xfe", b("[1]"), b("tekst")])
def test_ikke_json_objekt_afvises(payload):
    with pytest.raises(UgyldigBesked):
        fortolk("kamera/resultat", payload)


def test_laage_status():
    assert fortolk("laage/status", b({"lukket": True})).tilstand == "lukket"
    assert fortolk("laage/status", b({"lukket": False})).tilstand == "aaben"


@pytest.mark.parametrize("data", [{}, {"lukket": "ja"}, {"lukket": 1}])
def test_ugyldig_laage_status_afvises(data):
    with pytest.raises(UgyldigBesked):
        fortolk("laage/status", b(data))


def test_laas_status():
    assert fortolk("laas/status", b({"laast": True})).tilstand == "laast"


def test_forbindelse_er_ren_tekst():
    assert fortolk("pi/forbindelse", b"online").tilstand == "online"
    assert fortolk("arduino/forbindelse", b"offline").tilstand == "offline"
    with pytest.raises(UgyldigBesked):
        fortolk("pi/forbindelse", b"maaske")


def test_ukendt_emne_og_for_stor_besked_afvises():
    with pytest.raises(UgyldigBesked):
        fortolk("laas/kommando", b({"handling": "aabn"}))  # tjenesten lytter aldrig på kommandoer
    with pytest.raises(UgyldigBesked):
        fortolk("laage/status", b"x" * (MAKS_BYTES + 1))
