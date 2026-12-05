"""Udbakke: holder styr på, hvilke hændelser der er sendt videre til central API.

Alle hændelser i SQLite starter som ventende. En videresender henter dem i
rækkefølge, sender dem og markerer resultatet:

  0 VENTENDE  ikke sendt endnu, eller sendes igen efter en midlertidig fejl
  1 SENDT     modtageren har kvitteret
  2 AFVIST    modtageren har afvist den permanent (fx ugyldige data), sendes ikke igen

Ved midlertidige fejl (netværk nede, server utilgængelig) ventes stadig længere
mellem forsøgene, så internetudfald (#25) ikke giver en storm af forsøg.

Hvordan der sendes, er ikke besluttet endnu. Videresenderen tager derfor en
`send`-funktion udefra. Udbakken indeholder kun observationer fra de topics,
tjenesten lytter på. Den kan aldrig indeholde eller genafspille en låsekommando.
"""
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable
import json
import logging
import random
import threading
import time
import uuid

from local_api import database
from local_api.beskeder import EMNER, ESP32_TELEMETRI

log = logging.getLogger("local_api.udbakke")

VENTENDE, SENDT, AFVIST = 0, 1, 2
MAKS_FEJLTEKST = 500


def _tid(t: datetime) -> str:
    # Altid samme format, så tider kan sammenlignes som tekst i SQLite.
    return t.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _nu() -> datetime:
    return datetime.now(timezone.utc)


def ventetid(forsoeg: int, start: float = 5.0, maks: float = 900.0, jitter: float = 0.2,
             rnd: random.Random | None = None) -> float:
    """Sekunder til næste forsøg: 5, 10, 20, 40 … op til 15 minutter, ±20 % tilfældigt."""
    grund = min(maks, start * 2 ** max(0, forsoeg - 1))
    r = (rnd or random).uniform(-jitter, jitter)
    return grund * (1 + r)


@dataclass
class Kvittering:
    """Modtagerens svar. Hændelser, der hverken er modtaget eller afvist, prøves igen."""
    modtaget: set[str] = field(default_factory=set)
    afvist: dict[str, str] = field(default_factory=dict)  # uuid -> årsag


def som_besked(r) -> dict:
    """Formatforslag til central API (skal aftales med den webansvarlige)."""
    if r["emne"] not in (*EMNER, *ESP32_TELEMETRI):  # Kun observationer, ingen kommandoer.
        raise ValueError(f"Emne må ikke videresendes: {r['emne']}")
    return {
        "haendelse_uuid": r["uuid"],
        "skab": r["skab"],
        "emne": r["emne"],
        "data": json.loads(r["data_json"]),
        "modtaget_utc": r["modtaget_utc"],
    }


def hent_klar(sti: Path, antal: int = 50, nu: datetime | None = None, *,
              inkluder_schema3: bool = True) -> list[dict]:
    """De ældste ventende hændelser, hvis ventetid er udløbet."""
    nu_tekst = _tid(nu or _nu())
    conn = database._forbind(sti)
    try:
        raekker = conn.execute(
            "SELECT uuid, skab, emne, data_json, modtaget_utc FROM haendelser "
            "WHERE videresendt = ? AND (naeste_forsoeg_utc IS NULL OR naeste_forsoeg_utc <= ?) "
            "AND (? OR emne NOT IN ('status', 'state', 'climate')) ORDER BY id LIMIT ?",
            (VENTENDE, nu_tekst, inkluder_schema3, antal),
        ).fetchall()
    finally:
        conn.close()
    return [som_besked(r) for r in raekker]


def registrer(sti: Path, kvittering: Kvittering, sendte: list[str], nu: datetime | None = None,
              rnd: random.Random | None = None) -> None:
    """Opdatér udbakken efter et afsendelsesforsøg med hændelserne `sendte`."""
    nu = nu or _nu()
    conn = database._forbind(sti)
    try:
        with conn:
            for u in sendte:
                if u in kvittering.modtaget:
                    conn.execute(
                        "UPDATE haendelser SET videresendt = ?, videresendt_utc = ?, sidste_fejl = NULL, "
                        "naeste_forsoeg_utc = NULL WHERE uuid = ? AND videresendt = ?",
                        (SENDT, _tid(nu), u, VENTENDE),
                    )
                elif u in kvittering.afvist:
                    conn.execute(
                        "UPDATE haendelser SET videresendt = ?, sidste_fejl = ? WHERE uuid = ? AND videresendt = ?",
                        (AFVIST, str(kvittering.afvist[u])[:MAKS_FEJLTEKST], u, VENTENDE),
                    )
                else:
                    _udskyd(conn, u, "Ikke kvitteret af modtageren", nu, rnd)
    finally:
        conn.close()


def registrer_fejl(sti: Path, sendte: list[str], fejl: str, nu: datetime | None = None,
                   rnd: random.Random | None = None) -> None:
    """Midlertidig fejl for hele forsendelsen: prøv igen senere."""
    nu = nu or _nu()
    conn = database._forbind(sti)
    try:
        with conn:
            for u in sendte:
                _udskyd(conn, u, fejl, nu, rnd)
    finally:
        conn.close()


def _udskyd(conn, u: str, fejl: str, nu: datetime, rnd) -> None:
    raekke = conn.execute("SELECT forsoeg FROM haendelser WHERE uuid = ?", (u,)).fetchone()
    if raekke is None:
        return
    forsoeg = raekke["forsoeg"] + 1
    naeste = nu + timedelta(seconds=ventetid(forsoeg, rnd=rnd))
    conn.execute(
        "UPDATE haendelser SET forsoeg = ?, naeste_forsoeg_utc = ?, sidste_fejl = ? "
        "WHERE uuid = ? AND videresendt = ?",
        (forsoeg, _tid(naeste), fejl[:MAKS_FEJLTEKST], u, VENTENDE),
    )


def status(sti: Path) -> dict:
    """Overblik til /health: hvor meget venter, og hvor gammel er den ældste."""
    conn = database._forbind(sti)
    try:
        r = conn.execute(
            "SELECT "
            " SUM(videresendt = 0) AS ventende,"
            " SUM(videresendt = 1) AS sendt,"
            " SUM(videresendt = 2) AS afvist,"
            " SUM(videresendt = 0 AND forsoeg > 0) AS med_fejl,"
            " MIN(CASE WHEN videresendt = 0 THEN modtaget_utc END) AS aeldste_ventende_utc "
            "FROM haendelser"
        ).fetchone()
    finally:
        conn.close()
    return {
        "ventende": r["ventende"] or 0,
        "sendt": r["sendt"] or 0,
        "afvist": r["afvist"] or 0,
        "med_fejl": r["med_fejl"] or 0,
        "aeldste_ventende_utc": r["aeldste_ventende_utc"],
    }


def ryd_afsluttet_telemetri(sti: Path, nu: datetime | None = None) -> int:
    graense = _tid((nu or _nu()) - timedelta(days=7))
    conn = database._forbind(sti)
    try:
        with conn:
            return conn.execute(
                "DELETE FROM haendelser WHERE id IN (SELECT id FROM haendelser "
                "WHERE emne IN ('climate', 'state') AND videresendt IN (1, 2) "
                "AND modtaget_utc < ? ORDER BY id LIMIT 10000)", (graense,),
            ).rowcount
    finally:
        conn.close()


Afsender = Callable[[list[dict]], Kvittering]


class Videresender:
    """Baggrundstråd, der tømmer udbakken med en given `send`-funktion.

    `send` kaster en undtagelse ved midlertidige fejl (netværk, timeout, 5xx)
    og returnerer en Kvittering, når modtageren har svaret.
    """

    def __init__(self, sti: Path, send: Afsender, interval: float = 5.0, antal: int = 50,
                 heartbeat_skab: str | None = None, inkluder_schema3: bool = True):
        self.sti = sti
        self.send = send
        self.interval = interval
        self.antal = antal
        self.heartbeat_skab = heartbeat_skab
        self.inkluder_schema3 = inkluder_schema3
        self._stop = threading.Event()
        self._traad: threading.Thread | None = None

    def koer_een_gang(self) -> int:
        """Send én portion. Returnerer antal hændelser, der blev forsøgt sendt."""
        beskeder = hent_klar(self.sti, self.antal, inkluder_schema3=self.inkluder_schema3)
        if not beskeder:
            return 0
        uuider = [b["haendelse_uuid"] for b in beskeder]
        try:
            kvittering = self.send(beskeder)
        except Exception as fejl:  # alt fra send() regnes som midlertidigt
            log.warning("Videresendelse fejlede (%s hændelser): %s", len(uuider), type(fejl).__name__)
            registrer_fejl(self.sti, uuider, f"{type(fejl).__name__}: {fejl}")
            return len(uuider)
        registrer(self.sti, kvittering, uuider)
        log.info("Videresendt %s, afvist %s, venter %s",
                 len(kvittering.modtaget & set(uuider)), len(set(kvittering.afvist) & set(uuider)),
                 len(set(uuider) - kvittering.modtaget - set(kvittering.afvist)))
        return len(uuider)

    def send_heartbeat(self) -> None:
        heartbeat_id = str(uuid.uuid4())
        try:
            svar = self.send([{"haendelse_uuid": heartbeat_id, "skab": self.heartbeat_skab,
                               "emne": "pi/heartbeat", "data": {}, "modtaget_utc": _tid(_nu())}])
            if heartbeat_id not in svar.modtaget:
                log.warning("Central API kvitterede ikke for heartbeat")
        except Exception as fejl:
            log.warning("Heartbeat fejlede: %s", type(fejl).__name__)

    def _loekke(self):
        naeste_heartbeat = 0.0
        naeste_oprydning = 0.0
        while not self._stop.is_set():
            if self.heartbeat_skab and time.monotonic() >= naeste_heartbeat:
                self.send_heartbeat()
                naeste_heartbeat = time.monotonic() + 30
            if self.heartbeat_skab and time.monotonic() >= naeste_oprydning:
                try:
                    antal = ryd_afsluttet_telemetri(self.sti)
                    if antal:
                        log.info("Fjernede %s afsluttede telemetriobservationer", antal)
                except Exception:
                    log.exception("Kunne ikke rydde afsluttet telemetri")
                naeste_oprydning = time.monotonic() + 86400
            try:
                sendt = self.koer_een_gang()
            except Exception:
                log.exception("Uventet fejl i videresenderen")
                sendt = 0
            # Fuld portion: fortsæt straks. Ellers vent til næste runde.
            if sendt < self.antal:
                self._stop.wait(min(self.interval, 30) if self.heartbeat_skab else self.interval)

    def start(self) -> None:
        self._traad = threading.Thread(target=self._loekke, name="videresender", daemon=True)
        self._traad.start()

    def stop(self) -> None:
        self._stop.set()
        if self._traad:
            self._traad.join(timeout=10)
