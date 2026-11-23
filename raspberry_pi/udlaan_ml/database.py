"""Lokal SQLite-lagring af afleveringshændelser."""
from pathlib import Path
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
import sqlite3
import uuid


@dataclass(frozen=True)
class Haendelse:
    event_id: str
    timestamp_utc: str
    forventet_type: str
    genkendt_type: str
    sikkerhed: float
    laage_lukket: bool
    status: str
    forklaring: str

    def som_dict(self) -> dict:
        return asdict(self)


def opret_database(sti: Path) -> None:
    sti = Path(sti)
    sti.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(sti) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS afleveringer (
            event_id TEXT PRIMARY KEY,
            timestamp_utc TEXT NOT NULL,
            status TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            publiceret INTEGER NOT NULL DEFAULT 0
        )""")


def gem_aflevering(
    sti: Path, *, forventet_type: str, genkendt_type: str,
    sikkerhed: float, laage_lukket: bool, status: str, forklaring: str,
) -> Haendelse:
    """Gem før hændelsen returneres/offentliggøres; fejler DB, kommer ingen GODKENDT-respons."""
    opret_database(sti)
    event = Haendelse(
        event_id=str(uuid.uuid4()),
        timestamp_utc=datetime.now(timezone.utc).isoformat(),
        forventet_type=forventet_type,
        genkendt_type=genkendt_type,
        sikkerhed=sikkerhed,
        laage_lukket=laage_lukket,
        status=status,
        forklaring=forklaring,
    )
    with sqlite3.connect(sti) as conn:
        conn.execute(
            "INSERT INTO afleveringer (event_id, timestamp_utc, status, payload_json) VALUES (?, ?, ?, ?)",
            (event.event_id, event.timestamp_utc, event.status,
             json.dumps(event.som_dict(), ensure_ascii=False)),
        )
    return event


def hent_seneste(sti: Path, antal: int = 10) -> list[dict]:
    opret_database(sti)
    with sqlite3.connect(sti) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM afleveringer ORDER BY timestamp_utc DESC LIMIT ?",
            (antal,),
        ).fetchall()
    return [json.loads(row[0]) for row in rows]
