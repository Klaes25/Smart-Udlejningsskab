"""Validering af indgående MQTT-beskeder.

Alt fra netværket er utroværdigt. En besked gemmes kun, hvis den matcher
gruppens MQTT-aftale. Alt andet afvises med en forklaring og gemmes ikke.
"""
from dataclasses import dataclass
import json
import re

MAKS_BYTES = 4096
_GYLDIGT_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
KAMERA_STATUSSER = {"GODKENDT", "AFVENTER_KONTROL", "AFVENTER_LAAGE", "FEJL"}

# Emner tjenesten lytter på (relativt til udlaansskab/<skab>/).
KAMERA_RESULTAT = "kamera/resultat"
LAAGE_STATUS = "laage/status"
LAAS_STATUS = "laas/status"
FORBINDELSE_EMNER = ("arduino/forbindelse", "pi/forbindelse")
EMNER = (KAMERA_RESULTAT, LAAGE_STATUS, LAAS_STATUS, *FORBINDELSE_EMNER)
ESP32_TELEMETRI = ("status", "state", "climate")


class UgyldigBesked(ValueError):
    pass


@dataclass(frozen=True)
class Observation:
    emne: str
    data: dict
    # Hændelser (kamera/resultat) har et id, så QoS 1-dubletter kun gemmes én gang.
    # Tilstande (låge, lås, forbindelse) har ingen id. De gemmes kun, når værdien ændres.
    haendelse_id: str | None = None
    tilstand: str | None = None


def _json_objekt(payload: bytes) -> dict:
    try:
        data = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UgyldigBesked("Beskeden er ikke gyldig JSON") from exc
    if not isinstance(data, dict):
        raise UgyldigBesked("Beskeden skal være et JSON-objekt")
    return data


def _gyldigt_id(vaerdi, navn: str) -> str:
    if not isinstance(vaerdi, str) or not _GYLDIGT_ID.match(vaerdi):
        raise UgyldigBesked(f"{navn} mangler eller er ugyldigt (1-64 tegn: A-Z a-z 0-9 _ -)")
    return vaerdi


def _kamera_resultat(payload: bytes) -> Observation:
    data = _json_objekt(payload)
    anmodning_id = _gyldigt_id(data.get("anmodning_id"), "anmodning_id")
    if data.get("status") not in KAMERA_STATUSSER:
        raise UgyldigBesked(f"status skal være en af {sorted(KAMERA_STATUSSER)}")
    # event_id findes, når kameraet har gemt en aflevering. FEJL-svar har kun anmodning_id.
    event_id = data.get("event_id")
    if event_id is not None:
        _gyldigt_id(event_id, "event_id")
    sikkerhed = data.get("sikkerhed")
    if sikkerhed is not None and (
        isinstance(sikkerhed, bool) or not isinstance(sikkerhed, (int, float)) or not 0 <= sikkerhed <= 1
    ):
        raise UgyldigBesked("sikkerhed skal være et tal mellem 0 og 1")
    noegle = f"kamera:{event_id}" if event_id else f"kamera-anmodning:{anmodning_id}"
    return Observation(KAMERA_RESULTAT, data, haendelse_id=noegle)


def _bool_tilstand(emne: str, payload: bytes, felt: str, sand: str, falsk: str) -> Observation:
    data = _json_objekt(payload)
    vaerdi = data.get(felt)
    if not isinstance(vaerdi, bool):
        raise UgyldigBesked(f'{emne} skal være {{"{felt}": true/false}}')
    return Observation(emne, data, tilstand=sand if vaerdi else falsk)


def _forbindelse(emne: str, payload: bytes) -> Observation:
    # Kameratjenesten og Last Will sender ren tekst, ikke JSON.
    try:
        tekst = payload.decode("utf-8").strip()
    except UnicodeDecodeError as exc:
        raise UgyldigBesked("Forbindelsesstatus er ikke gyldig tekst") from exc
    if tekst not in {"online", "offline"}:
        raise UgyldigBesked("Forbindelsesstatus skal være 'online' eller 'offline'")
    return Observation(emne, {"status": tekst}, tilstand=tekst)


def fortolk(emne: str, payload: bytes) -> Observation:
    """Validér en besked. `emne` er topic'et uden udlaansskab/<skab>/."""
    if len(payload) > MAKS_BYTES:
        raise UgyldigBesked(f"Beskeden er større end {MAKS_BYTES} bytes")
    if emne == KAMERA_RESULTAT:
        return _kamera_resultat(payload)
    if emne == LAAGE_STATUS:
        return _bool_tilstand(emne, payload, "lukket", "lukket", "aaben")
    if emne == LAAS_STATUS:
        # Feltnavnet "laast" er et forslag. Det skal bekræftes med Arduino-koden.
        return _bool_tilstand(emne, payload, "laast", "laast", "aaben")
    if emne in FORBINDELSE_EMNER:
        return _forbindelse(emne, payload)
    raise UgyldigBesked(f"Ukendt emne: {emne}")
