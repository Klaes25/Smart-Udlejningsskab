"""Lokal SQLite på Pi'en. Alle queries er parametriserede."""
from datetime import datetime, timezone
from pathlib import Path
import json
import sqlite3
import uuid

from local_api.beskeder import Observation

_SKEMA = """
CREATE TABLE IF NOT EXISTS haendelser (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    haendelse_id  TEXT UNIQUE,              -- NULL for tilstandsskift
    skab          TEXT NOT NULL,
    emne          TEXT NOT NULL,
    data_json     TEXT NOT NULL,
    modtaget_utc  TEXT NOT NULL,
    videresendt   INTEGER NOT NULL DEFAULT 0 -- udbakke: 0 ventende, 1 sendt, 2 afvist (se udbakke.py)
);
CREATE TABLE IF NOT EXISTS tilstand (
    skab          TEXT NOT NULL,
    emne          TEXT NOT NULL,
    vaerdi        TEXT NOT NULL,
    opdateret_utc TEXT NOT NULL,
    PRIMARY KEY (skab, emne)
);
CREATE TABLE IF NOT EXISTS esp32_journal (
    skab TEXT NOT NULL,
    locker_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    modtaget_utc TEXT NOT NULL,
    PRIMARY KEY (skab, locker_id, event_id)
);
"""


def _forbind(sti: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(sti, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


# Kolonner til udbakken. Tilføjes også til eksisterende databaser (fx på test-Pi'en).
_UDBAKKE_KOLONNER = {
    "uuid": "TEXT",                                # fast id, som følger hændelsen til central API
    "forsoeg": "INTEGER NOT NULL DEFAULT 0",       # antal mislykkede afsendelser
    "naeste_forsoeg_utc": "TEXT",                  # NULL = klar nu
    "sidste_fejl": "TEXT",
    "videresendt_utc": "TEXT",
}


def opret(sti: Path) -> None:
    sti = Path(sti)
    sti.parent.mkdir(parents=True, exist_ok=True)
    conn = _forbind(sti)
    try:
        with conn:
            conn.execute("PRAGMA journal_mode=WAL")  # API'et kan læse, mens MQTT skriver
            conn.executescript(_SKEMA)
            findes = {r["name"] for r in conn.execute("PRAGMA table_info(haendelser)")}
            for navn, type_ in _UDBAKKE_KOLONNER.items():
                if navn not in findes:
                    # Navn og type kommer fra konstanten ovenfor, ikke fra input.
                    conn.execute(f"ALTER TABLE haendelser ADD COLUMN {navn} {type_}")
            for (raekke_id,) in conn.execute("SELECT id FROM haendelser WHERE uuid IS NULL").fetchall():
                conn.execute("UPDATE haendelser SET uuid = ? WHERE id = ?", (str(uuid.uuid4()), raekke_id))
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS haendelser_uuid ON haendelser (uuid)")
            conn.execute("CREATE INDEX IF NOT EXISTS haendelser_udbakke ON haendelser (videresendt, id)")
    finally:
        conn.close()


def gem(sti: Path, skab: str, obs: Observation, *, forny_efter: int | None = None,
        forny_efter_status: bool = False) -> bool:
    """Gem en observation. Returnerer True, hvis den var ny.

    Hændelser med samme id gemmes kun én gang. En tilstand gemmes kun som
    hændelse, når værdien ændres, så retained beskeder ved genforbindelse
    ikke giver dubletter. Forny_efter tillader periodiske målinger i sekunder.
    Forny_efter_status gemmer den første live-måling efter ændret ESP32-status.
    """
    nu = datetime.now(timezone.utc)
    data_json = json.dumps(obs.data, ensure_ascii=False)
    conn = _forbind(sti)
    try:
        with conn:  # én transaktion: tilstand og hændelse gemmes samlet eller slet ikke
            conn.execute("BEGIN IMMEDIATE")
            if obs.haendelse_id and conn.execute(
                "SELECT 1 FROM haendelser WHERE haendelse_id = ?", (obs.haendelse_id,)
            ).fetchone():
                return False
            if obs.tilstand is not None:
                raekke = conn.execute(
                    "SELECT vaerdi, opdateret_utc FROM tilstand WHERE skab = ? AND emne = ?", (skab, obs.emne)
                ).fetchone()
                if raekke and raekke["vaerdi"] == obs.tilstand:
                    kan_fornys = forny_efter is not None and (
                        nu - datetime.fromisoformat(raekke["opdateret_utc"])
                    ).total_seconds() >= forny_efter
                    if not kan_fornys and forny_efter_status:
                        status = conn.execute(
                            "SELECT opdateret_utc FROM tilstand WHERE skab = ? AND emne = 'status'",
                            (skab,),
                        ).fetchone()
                        kan_fornys = status is not None and status["opdateret_utc"] > raekke["opdateret_utc"]
                    if not kan_fornys:
                        return False
                conn.execute(
                    "INSERT INTO tilstand (skab, emne, vaerdi, opdateret_utc) VALUES (?, ?, ?, ?) "
                    "ON CONFLICT (skab, emne) DO UPDATE SET vaerdi = excluded.vaerdi, "
                    "opdateret_utc = excluded.opdateret_utc",
                    (skab, obs.emne, obs.tilstand, nu.isoformat()),
                )
            cur = conn.execute(
                "INSERT OR IGNORE INTO haendelser (uuid, haendelse_id, skab, emne, data_json, modtaget_utc) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (str(uuid.uuid5(uuid.NAMESPACE_URL, "udlaansskab/" + obs.haendelse_id))
                 if obs.emne == "climate" and obs.haendelse_id else str(uuid.uuid4()), obs.haendelse_id, skab, obs.emne, data_json, nu.isoformat()),
            )
            return cur.rowcount == 1
    finally:
        conn.close()


def hent_haendelser(sti: Path, antal: int = 50) -> list[dict]:
    conn = _forbind(sti)
    try:
        raekker = conn.execute(
            "SELECT id, uuid, haendelse_id, skab, emne, data_json, modtaget_utc, videresendt "
            "FROM haendelser ORDER BY id DESC LIMIT ?",
            (antal,),
        ).fetchall()
    finally:
        conn.close()
    return [
        {**{k: r[k] for k in r.keys() if k != "data_json"},
         "videresendt": r["videresendt"] == 1, "data": json.loads(r["data_json"])}
        for r in raekker
    ]


def hent_tilstand(sti: Path, skab: str) -> dict:
    conn = _forbind(sti)
    try:
        raekker = conn.execute(
            "SELECT emne, vaerdi, opdateret_utc FROM tilstand WHERE skab = ? ORDER BY emne", (skab,)
        ).fetchall()
    finally:
        conn.close()
    return {r["emne"]: {"vaerdi": r["vaerdi"], "opdateret_utc": r["opdateret_utc"]} for r in raekker}


def journalfoer_esp32(sti: Path, skab: str, data: dict) -> bool:
    """Journalfør en hændelse før MQTT-kvittering."""
    nu = datetime.now(timezone.utc).isoformat()
    data_json = json.dumps(data, sort_keys=True, ensure_ascii=True)
    conn = _forbind(sti)
    try:
        with conn:
            noegle = (skab, data["locker_id"], data["event_id"])
            cur = conn.execute(
                "INSERT INTO esp32_journal VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                (*noegle, data_json, nu),
            )
            if cur.rowcount == 1:
                return True
            gemt = conn.execute(
                "SELECT data_json FROM esp32_journal WHERE skab = ? AND locker_id = ? AND event_id = ?",
                noegle,
            ).fetchone()
            if gemt["data_json"] != data_json:
                raise ValueError("ESP32 genbrugte et event_id med en anden besked")
            return False
    finally:
        conn.close()


def er_tilgaengelig(sti: Path) -> bool:
    try:
        conn = _forbind(sti)
        try:
            conn.execute("SELECT 1 FROM haendelser LIMIT 1")
        finally:
            conn.close()
        return True
    except sqlite3.Error:
        return False
