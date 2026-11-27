import json

import httpx
import pytest
from fastapi.testclient import TestClient

from local_api import database, udbakke
from local_api.afsender import AfsendelsesFejl, HttpAfsender, fortolk_kvittering
from local_api.beskeder import fortolk
from local_api.config import Indstillinger
from local_api.udbakke import Videresender

URL = "https://central.example/api/pi/haendelser"
TOKEN = "hemmeligt-test-token"


@pytest.fixture
def db(tmp_path):
    sti = tmp_path / "test.db"
    database.opret(sti)
    return sti


def gem_laage(db, lukket):
    database.gem(db, "skab1", fortolk("laage/status", json.dumps({"lukket": lukket}).encode()))


def gem_kamera(db, nr):
    data = {"anmodning_id": f"a{nr}", "status": "GODKENDT", "event_id": f"e{nr}"}
    database.gem(db, "skab1", fortolk("kamera/resultat", json.dumps(data).encode()))


def afsender(handler):
    return HttpAfsender(URL, TOKEN, "skab1", transport=httpx.MockTransport(handler))


def besked(u):
    return {"haendelse_uuid": u, "skab": "skab1", "emne": "laage/status", "data": {"lukket": True},
            "modtaget_utc": "2026-11-27T10:00:00+00:00"}


# --- Forespørgslen ---

def test_sender_token_og_aftalt_format():
    set_ = {}

    def handler(req):
        set_["auth"] = req.headers["authorization"]
        set_["krop"] = json.loads(req.content)
        return httpx.Response(200, json={"modtaget": ["u1"]})

    kv = afsender(handler)([besked("u1")])
    assert set_["auth"] == f"Bearer {TOKEN}"
    assert set_["krop"] == {"skab": "skab1", "haendelser": [besked("u1")]}
    assert kv.modtaget == {"u1"} and kv.afvist == {}


@pytest.mark.parametrize("status", [400, 401, 403, 404, 422, 500, 503])
def test_alt_andet_end_200_er_midlertidigt(status):
    with pytest.raises(AfsendelsesFejl, match=f"HTTP {status}"):
        afsender(lambda req: httpx.Response(status))([besked("u1")])


def test_foelger_ikke_omdirigering_med_token():
    kald = []

    def handler(req):
        kald.append(str(req.url))
        return httpx.Response(302, headers={"location": "https://ondsindet.example/"})

    with pytest.raises(AfsendelsesFejl, match="HTTP 302"):
        afsender(handler)([besked("u1")])
    assert kald == [URL]


def test_netvaerksfejl_lækker_ikke_token():
    def handler(req):
        raise httpx.ConnectError("forbindelse nægtet", request=req)

    with pytest.raises(AfsendelsesFejl) as fejl:
        afsender(handler)([besked("u1")])
    assert TOKEN not in str(fejl.value)


def test_timeout_er_midlertidig():
    def handler(req):
        raise httpx.ReadTimeout("for langsom", request=req)

    with pytest.raises(AfsendelsesFejl, match="ReadTimeout"):
        afsender(handler)([besked("u1")])


def test_svar_som_ikke_er_json():
    with pytest.raises(AfsendelsesFejl, match="ikke JSON"):
        afsender(lambda req: httpx.Response(200, text="<html>"))([besked("u1")])


def test_for_stort_svar():
    with pytest.raises(AfsendelsesFejl, match="for stort"):
        afsender(lambda req: httpx.Response(200, content=b" " * 300_000))([besked("u1")])


# --- Kvitteringen ---

def test_kvittering_ignorerer_uuider_der_ikke_blev_sendt():
    kv = fortolk_kvittering({"modtaget": ["u1", "fremmed"],
                             "afvist": [{"haendelse_uuid": "anden", "aarsag": "x"}]}, {"u1", "u2"})
    assert kv.modtaget == {"u1"} and kv.afvist == {}


def test_kvittering_modtaget_vinder_over_afvist():
    kv = fortolk_kvittering({"modtaget": ["u1"], "afvist": [{"haendelse_uuid": "u1", "aarsag": "x"}]}, {"u1"})
    assert kv.modtaget == {"u1"} and kv.afvist == {}


def test_kvittering_afvisning_uden_aarsag_og_lang_aarsag():
    kv = fortolk_kvittering({"afvist": [{"haendelse_uuid": "u1"},
                                        {"haendelse_uuid": "u2", "aarsag": "x" * 5000}]}, {"u1", "u2"})
    assert kv.afvist["u1"] == "Afvist uden årsag"
    assert len(kv.afvist["u2"]) == udbakke.MAKS_FEJLTEKST


@pytest.mark.parametrize("krop", [
    [], "ok", {"modtaget": "u1"}, {"modtaget": [1]}, {"afvist": {"u1": "x"}},
    {"afvist": ["u1"]}, {"afvist": [{"haendelse_uuid": 1}]}, {"afvist": [{"haendelse_uuid": "u1", "aarsag": 2}]},
])
def test_kvittering_i_forkert_format_afvises(krop):
    with pytest.raises(AfsendelsesFejl):
        fortolk_kvittering(krop, {"u1"})


def test_tom_kvittering_betyder_proev_igen():
    kv = fortolk_kvittering({}, {"u1"})
    assert kv.modtaget == set() and kv.afvist == {}


# --- Konfiguration ---

@pytest.mark.parametrize("url", [
    "http://central.example/api",          # ukrypteret ud af maskinen
    "ftp://central.example/",
    "https:///uden-vaert",
    "https://bruger:kode@central.example/",
    "https://central.example/api?token=x",
])
def test_ugyldig_central_url_afvises(url):
    with pytest.raises(ValueError):
        Indstillinger(central_api_url=url, central_api_token="t")


def test_http_tilladt_til_localhost_og_token_kraeves():
    Indstillinger(central_api_url="http://127.0.0.1:9000/api/pi/haendelser", central_api_token="t")
    with pytest.raises(ValueError, match="TOKEN"):
        Indstillinger(central_api_url=URL)


def test_token_og_adgangskode_vises_ikke_i_repr():
    ind = Indstillinger(central_api_url=URL, central_api_token=TOKEN, mqtt_adgangskode="mqtt-kode")
    assert TOKEN not in repr(ind) and "mqtt-kode" not in repr(ind)


# --- Ende til ende mod den falske modtager (i processen, uden netværk) ---

@pytest.fixture
def falsk(monkeypatch):
    from tools import falsk_modtager
    monkeypatch.setattr(falsk_modtager, "TOKEN", TOKEN)
    falsk_modtager.app.state.tilstand = "ok"
    falsk_modtager.app.state.modtaget = {}
    falsk_modtager.app.state.dubletter = 0
    klient = TestClient(falsk_modtager.app)

    def handler(req):
        svar = klient.request(req.method, req.url.path, headers=dict(req.headers), content=req.content)
        return httpx.Response(svar.status_code, content=svar.content, headers=svar.headers)

    return klient, httpx.MockTransport(handler)


def test_udfald_og_genforbindelse_bevarer_uuid_og_maaletid(db, falsk):
    klient, transport = falsk
    gem_laage(db, True); gem_kamera(db, 1); gem_laage(db, False)
    foer = {b["haendelse_uuid"]: b for b in udbakke.hent_klar(db)}
    v = Videresender(db, HttpAfsender(URL, TOKEN, "skab1", transport=transport))

    klient.post("/test/tilstand", json={"tilstand": "nede"})
    assert v.koer_een_gang() == 3
    s = udbakke.status(db)
    assert s["ventende"] == 3 and s["med_fejl"] == 3 and s["sendt"] == 0

    # Ventetiden er udløbet, og modtageren er oppe igen.
    conn = database._forbind(db)
    with conn:
        conn.execute("UPDATE haendelser SET naeste_forsoeg_utc = NULL")
    conn.close()
    klient.post("/test/tilstand", json={"tilstand": "ok"})
    assert v.koer_een_gang() == 3
    assert udbakke.status(db)["sendt"] == 3

    modtaget = {h["haendelse_uuid"]: h for h in klient.get("/test/status").json()["modtaget"]}
    assert modtaget == foer  # samme uuid, data og måletid som før udfaldet
    assert v.koer_een_gang() == 0  # intet sendes igen


def test_forkert_token_giver_ingen_aendring(db, falsk):
    _, transport = falsk
    gem_laage(db, True)
    v = Videresender(db, HttpAfsender(URL, "forkert", "skab1", transport=transport))
    v.koer_een_gang()
    s = udbakke.status(db)
    assert s["sendt"] == 0 and s["ventende"] == 1 and s["med_fejl"] == 1


def test_permanent_afvisning_rammer_kun_den_naevnte(db, falsk):
    klient, transport = falsk
    gem_laage(db, True); gem_kamera(db, 1)
    klient.post("/test/tilstand", json={"tilstand": "afvis_kamera"})
    Videresender(db, HttpAfsender(URL, TOKEN, "skab1", transport=transport)).koer_een_gang()
    s = udbakke.status(db)
    assert s["sendt"] == 1 and s["afvist"] == 1 and s["ventende"] == 0


def test_tavs_modtager_giver_gensendelse(db, falsk):
    klient, transport = falsk
    gem_laage(db, True)
    klient.post("/test/tilstand", json={"tilstand": "tavs"})
    Videresender(db, HttpAfsender(URL, TOKEN, "skab1", transport=transport)).koer_een_gang()
    s = udbakke.status(db)
    assert s["ventende"] == 1 and s["med_fejl"] == 1
