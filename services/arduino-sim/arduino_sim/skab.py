"""Skabets fysiske tilstand og regler, uden MQTT, så det kan testes direkte.

Reglerne efterligner det rigtige skab:
- Lågen kan ikke åbnes, mens låsen er låst.
- Låsen kan ikke låse, mens lågen står åben.

Formatet på laas/kommando er IKKE aftalt endnu. Det her er et forslag:
    {"kommando": "aabn" | "laas", "kommando_id": "abc123", "tidspunkt": "2026-11-26T10:00:00+00:00"}
"""
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import json
import re

MAKS_BYTES = 4096
MAKS_ALDER = timedelta(seconds=30)      # ældre kommandoer afvises (replay)
MAKS_FREMTID = timedelta(seconds=5)     # lidt urforskel tillades
KOMMANDOER = {"aabn", "laas"}  # MQTT-aftalen (docs/MQTT.md)
_GYLDIGT_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class Afvist(ValueError):
    """En handling eller kommando, skabet ikke udfører."""


@dataclass
class Skab:
    lukket: bool = True
    laast: bool = True
    # Seneste kommando-id'er, så en QoS 1-dublet ikke udføres to gange.
    sete_ids: deque = field(default_factory=lambda: deque(maxlen=200))

    # ---------- beskeder ud ----------
    def laage_besked(self) -> dict:
        return {"lukket": self.lukket}

    def laas_besked(self) -> dict:
        return {"laast": self.laast}

    # ---------- fysiske handlinger ----------
    def aabn_laage(self) -> None:
        if not self.lukket:
            raise Afvist("Lågen er allerede åben")
        if self.laast:
            raise Afvist("Lågen kan ikke åbnes, når låsen er låst")
        self.lukket = False

    def luk_laage(self) -> None:
        if self.lukket:
            raise Afvist("Lågen er allerede lukket")
        self.lukket = True

    def laas(self) -> None:
        if self.laast:
            raise Afvist("Låsen er allerede låst")
        if not self.lukket:
            raise Afvist("Låsen kan ikke låse, mens lågen er åben")
        self.laast = True

    def laas_op(self) -> None:
        if not self.laast:
            raise Afvist("Låsen er allerede låst op")
        self.laast = False

    # ---------- kommando fra MQTT ----------
    def udfoer_kommando(self, payload: bytes, retained: bool, nu: datetime | None = None) -> dict:
        """Validér og udfør en laas/kommando. Returnerer den godkendte kommando.

        Kaster Afvist med en forklaring, hvis kommandoen ikke må udføres.
        """
        if retained:
            # En retained kommando kan være gammel og ville blive afspillet ved hver genstart.
            raise Afvist("Retained kommandoer afvises")
        if len(payload) > MAKS_BYTES:
            raise Afvist(f"Kommandoen er større end {MAKS_BYTES} bytes")
        try:
            data = json.loads(payload.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise Afvist("Kommandoen er ikke gyldig JSON") from exc
        if not isinstance(data, dict):
            raise Afvist("Kommandoen skal være et JSON-objekt")

        kommando_id = data.get("kommando_id")
        if not isinstance(kommando_id, str) or not _GYLDIGT_ID.match(kommando_id):
            raise Afvist("kommando_id mangler eller er ugyldigt (1-64 tegn: A-Z a-z 0-9 _ -)")
        if kommando_id in self.sete_ids:
            raise Afvist(f"Dublet: kommando_id {kommando_id} er allerede modtaget")

        kommando = data.get("kommando")
        if kommando not in KOMMANDOER:
            raise Afvist(f"kommando skal være en af {sorted(KOMMANDOER)}")

        tidspunkt = _tidspunkt(data.get("tidspunkt"))
        nu = nu or datetime.now(timezone.utc)
        if nu - tidspunkt > MAKS_ALDER:
            raise Afvist("Kommandoen er for gammel")
        if tidspunkt - nu > MAKS_FREMTID:
            raise Afvist("Kommandoens tidspunkt ligger i fremtiden")

        # Id'et huskes også hvis handlingen fejler, så samme kommando ikke prøves igen.
        self.sete_ids.append(kommando_id)
        if kommando == "aabn":
            self.laas_op()
        else:
            self.laas()
        return {"kommando": kommando, "kommando_id": kommando_id}


def _tidspunkt(vaerdi) -> datetime:
    if not isinstance(vaerdi, str):
        raise Afvist("tidspunkt mangler (ISO 8601 med tidszone)")
    try:
        t = datetime.fromisoformat(vaerdi)
    except ValueError as exc:
        raise Afvist("tidspunkt er ikke gyldig ISO 8601") from exc
    if t.tzinfo is None:
        raise Afvist("tidspunkt skal have tidszone, fx +00:00")
    return t
