"""Falsk central API til test af Pi'ens afsender. Kun til testdata, aldrig drift.

Start (kun på loopback):
  FALSK_TOKEN=test-token .venv/bin/uvicorn tools.falsk_modtager:app --host 127.0.0.1 --port 9000

Tilstand skiftes under kørsel, så udfald kan afprøves uden genstart:
  curl -X POST 127.0.0.1:9000/test/tilstand -H 'content-type: application/json' -d '{"tilstand":"nede"}'

  ok           kvitterer for alle gyldige hændelser
  nede         svarer 503 (som et udfald)
  afvis_kamera afviser kamera/resultat permanent, kvitterer for resten
  tavs         svarer 200 uden kvittering (hændelserne skal prøves igen)
"""
import os
import secrets

from fastapi import FastAPI, Header, HTTPException, Request

TOKEN = os.environ.get("FALSK_TOKEN", "")
TILSTANDE = {"ok", "nede", "afvis_kamera", "tavs"}

app = FastAPI(title="Falsk central API")
app.state.tilstand = "ok"
app.state.modtaget = {}      # uuid -> hændelse (dubletter fjernes på uuid)
app.state.forespoergsler = 0
app.state.dubletter = 0


@app.post("/api/pi/haendelser")
async def modtag(request: Request, authorization: str = Header("")):
    app.state.forespoergsler += 1
    if not TOKEN or not secrets.compare_digest(authorization, f"Bearer {TOKEN}"):
        raise HTTPException(401, "Forkert token")
    if app.state.tilstand == "nede":
        raise HTTPException(503, "Nede (test)")
    krop = await request.json()
    if app.state.tilstand == "tavs":
        return {}
    modtaget, afvist = [], []
    for h in krop.get("haendelser", []):
        u = h.get("haendelse_uuid")
        if app.state.tilstand == "afvis_kamera" and h.get("emne") == "kamera/resultat":
            afvist.append({"haendelse_uuid": u, "aarsag": "Afvist i test"})
            continue
        if u in app.state.modtaget:
            app.state.dubletter += 1
        app.state.modtaget[u] = h
        modtaget.append(u)
    return {"modtaget": modtaget, "afvist": afvist}


@app.post("/test/tilstand")
async def saet_tilstand(krop: dict):
    if krop.get("tilstand") not in TILSTANDE:
        raise HTTPException(422, f"Tilstand skal være en af {sorted(TILSTANDE)}")
    app.state.tilstand = krop["tilstand"]
    return {"tilstand": app.state.tilstand}


@app.get("/test/status")
async def status():
    return {"tilstand": app.state.tilstand, "forespoergsler": app.state.forespoergsler,
            "dubletter": app.state.dubletter, "modtaget": list(app.state.modtaget.values())}
