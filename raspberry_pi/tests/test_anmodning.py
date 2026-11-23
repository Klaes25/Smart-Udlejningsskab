import json

import pytest

from udlaan_ml.anmodning import (
    FEJL, UgyldigAnmodning, fejlsvar, fortolk_anmodning, fortolk_laage_status,
)

KLASSER = ["sd_adapter", "tom", "usb_stik"]


def b(data) -> bytes:
    return json.dumps(data).encode()


def test_gyldig_anmodning():
    a = fortolk_anmodning(b({"anmodning_id": "a19", "forventet_type": "usb_stik", "udlaan_id": 42}), KLASSER)
    assert (a.anmodning_id, a.forventet_type, a.udlaan_id) == ("a19", "usb_stik", 42)


def test_udlaan_id_er_valgfrit():
    assert fortolk_anmodning(b({"anmodning_id": "a1", "forventet_type": "sd_adapter"}), KLASSER).udlaan_id is None


@pytest.mark.parametrize("payload", [b"ikke json", b"\xff\xfe", b("[1, 2]"), b("tekst")])
def test_ikke_et_json_objekt_afvises_uden_id(payload):
    with pytest.raises(UgyldigAnmodning) as fejl:
        fortolk_anmodning(payload, KLASSER)
    assert fejl.value.anmodning_id is None


@pytest.mark.parametrize("anmodning_id", [None, "", 17, "../../etc/passwd", "a b", "x" * 65])
def test_ugyldigt_anmodning_id_afvises(anmodning_id):
    # Id'et bruges i filnavnet, så sti-tegn må ikke slippe igennem.
    with pytest.raises(UgyldigAnmodning):
        fortolk_anmodning(b({"anmodning_id": anmodning_id, "forventet_type": "usb_stik"}), KLASSER)


@pytest.mark.parametrize("forventet", [None, "", "tom", "hammer", 3])
def test_ugyldig_forventet_type_afvises_med_id(forventet):
    with pytest.raises(UgyldigAnmodning) as fejl:
        fortolk_anmodning(b({"anmodning_id": "a5", "forventet_type": forventet}), KLASSER)
    assert fejl.value.anmodning_id == "a5"  # så backenden kan få et fejlsvar


@pytest.mark.parametrize("udlaan_id", ["42", 4.2, True])
def test_udlaan_id_skal_vaere_heltal(udlaan_id):
    with pytest.raises(UgyldigAnmodning):
        fortolk_anmodning(b({"anmodning_id": "a6", "forventet_type": "usb_stik", "udlaan_id": udlaan_id}), KLASSER)


@pytest.mark.parametrize("payload,forventet", [
    (b({"lukket": True}), True),
    (b({"lukket": False}), False),
    (b({"lukket": "true"}), None),   # tekst er ikke en bool
    (b({"lukket": 1}), None),
    (b({}), None),
    (b"rod", None),
])
def test_laage_status(payload, forventet):
    assert fortolk_laage_status(payload) is forventet


def test_fejlsvar_er_aldrig_godkendt():
    svar = fejlsvar("a7", "noget gik galt")
    assert svar["status"] == FEJL != "GODKENDT"
    assert svar["anmodning_id"] == "a7"
