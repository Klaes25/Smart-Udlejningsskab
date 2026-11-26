"""FastAPI-app. Kun læsende endpoints. Kør bundet til 127.0.0.1 (se README).

Start:  uvicorn local_api.app:app --host 127.0.0.1 --port 8000
"""
from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse

from local_api import database, udbakke
from local_api.config import Indstillinger


def lav_app(ind: Indstillinger | None = None) -> FastAPI:
    ind = ind or Indstillinger.fra_miljoe()

    @asynccontextmanager
    async def levetid(app: FastAPI):
        database.opret(ind.db_sti)
        modtager = None
        if ind.start_mqtt:
            from local_api.mqtt_modtager import MqttModtager
            modtager = MqttModtager(ind)
            modtager.start()
        app.state.modtager = modtager
        try:
            yield
        finally:
            if modtager:
                modtager.stop()

    app = FastAPI(title="Smart Udlejningsskab – lokal Pi-tjeneste", lifespan=levetid)

    @app.get("/health")
    def health():
        db_ok = database.er_tilgaengelig(ind.db_sti)
        mqtt = app.state.modtager.status() if app.state.modtager else {"forbundet": False, "deaktiveret": True}
        ok = db_ok and (mqtt["forbundet"] or not ind.start_mqtt)
        return JSONResponse(
            status_code=200 if ok else 503,
            content={"status": "ok" if ok else "fejl", "database": db_ok, "mqtt": mqtt, "skab": ind.skab,
                     "udbakke": udbakke.status(ind.db_sti) if db_ok else None},
        )

    @app.get("/haendelser")
    def haendelser(antal: int = Query(50, ge=1, le=500)):
        return database.hent_haendelser(ind.db_sti, antal)

    @app.get("/tilstand")
    def tilstand():
        return database.hent_tilstand(ind.db_sti, ind.skab)

    return app


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
app = lav_app()
