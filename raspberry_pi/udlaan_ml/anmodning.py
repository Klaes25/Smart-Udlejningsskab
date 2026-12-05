"""Validering af beskeder på topic'et kamera/anmodning.

Beskeder fra netværket er utroværdige: de kan mangle felter, have forkerte typer
eller være ren støj. Alt tjekkes her, før kameraet eller databasen bruges.
"""
from dataclasses import dataclass
import json
import re

from udlaan_ml.decision import TOM_KLASSE

FEJL = "FEJL"  # status når anmodningen ikke kunne behandles – aldrig en godkendelse
_GYLDIGT_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class UgyldigAnmodning(ValueError):
    """Anmodningen kan ikke behandles. anmodning_id er sat, hvis den kunne læses."""

    def __init__(self, besked: str, anmodning_id: str | None = None):
        super().__init__(besked)
        self.anmodning_id = anmodning_id


@dataclass(frozen=True)
class KameraAnmodning:
    anmodning_id: str
    forventet_type: str
    udlaan_id: int | None = None


def fortolk_anmodning(payload: bytes, kendte_klasser: list[str]) -> KameraAnmodning:
    try:
        data = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UgyldigAnmodning("Beskeden er ikke gyldig JSON") from exc
    if not isinstance(data, dict):
        raise UgyldigAnmodning("Beskeden skal være et JSON-objekt")

    anmodning_id = data.get("anmodning_id")
    # Kun sikre tegn: id'et bruges også i filnavnet på billedet.
    if not isinstance(anmodning_id, str) or not _GYLDIGT_ID.match(anmodning_id):
        raise UgyldigAnmodning("anmodning_id mangler eller er ugyldigt (1-64 tegn: A-Z a-z 0-9 _ -)")

    forventet = data.get("forventet_type")
    if not isinstance(forventet, str) or not forventet:
        raise UgyldigAnmodning("forventet_type mangler", anmodning_id)
    if forventet == TOM_KLASSE:
        raise UgyldigAnmodning(f"'{TOM_KLASSE}' kan ikke være en forventet genstandstype", anmodning_id)
    if forventet not in kendte_klasser:
        raise UgyldigAnmodning(
            f"Ukendt forventet_type '{forventet}'. Kendte: {kendte_klasser}", anmodning_id
        )

    udlaan_id = data.get("udlaan_id")
    # bool er en undertype af int i Python, så den skal udelukkes eksplicit.
    if udlaan_id is not None and (isinstance(udlaan_id, bool) or not isinstance(udlaan_id, int)):
        raise UgyldigAnmodning("udlaan_id skal være et heltal", anmodning_id)

    return KameraAnmodning(anmodning_id, forventet, udlaan_id)


def fortolk_laage_status(payload: bytes) -> bool | None:
    """Returnér True/False for lågen, eller None hvis beskeden ikke kan læses.

    None behandles som 'ikke lukket', så en ødelagt besked aldrig giver godkendelse.
    """
    try:
        data = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if isinstance(data, dict) and isinstance(data.get("lukket"), bool):
        return data["lukket"]
    return None


def fortolk_esp32(payload: bytes, locker_id: str) -> dict | None:
    if len(payload) > 4096:
        return None
    try:
        data = json.loads(payload.decode("utf-8"))
    except (ValueError, RecursionError):
        return None
    if (not isinstance(data, dict) or type(data.get("schema")) is not int or data["schema"] != 3
            or data.get("locker_id") != locker_id):
        return None
    boot_id = data.get("boot_id")
    if not isinstance(boot_id, str) or not re.fullmatch(r"[0-9a-f]{32}", boot_id):
        return None
    return data


def fejlsvar(anmodning_id: str, forklaring: str) -> dict:
    return {"anmodning_id": anmodning_id, "status": FEJL, "forklaring": forklaring}
