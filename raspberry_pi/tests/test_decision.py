import pytest
from udlaan_ml.decision import (
    vurder_aflevering, GODKENDT, AFVENTER_KONTROL, AFVENTER_LAAGE,
)


def test_f11_korrekt_lukket_og_sikker():
    v = vurder_aflevering("raspberry_pi", "raspberry_pi", 0.95, True)
    assert v.status == GODKENDT


def test_f11_aaben_laage():
    assert vurder_aflevering("raspberry_pi", "raspberry_pi", 0.95, False).status == AFVENTER_LAAGE


def test_f12_forkert_genstand():
    assert vurder_aflevering("raspberry_pi", "arduino", 0.98, True).status == AFVENTER_KONTROL


def test_f12_usikkert_resultat():
    assert vurder_aflevering("raspberry_pi", "raspberry_pi", 0.60, True).status == AFVENTER_KONTROL


def test_f12_tomt_skab():
    assert vurder_aflevering("raspberry_pi", "tom", 0.99, True).status == AFVENTER_KONTROL


def test_tomt_skab_kan_ikke_vaere_forventet_type():
    with pytest.raises(ValueError):
        vurder_aflevering("tom", "tom", 0.99, True)


def test_ugyldig_score():
    with pytest.raises(ValueError):
        vurder_aflevering("raspberry_pi", "raspberry_pi", float("nan"), True)
