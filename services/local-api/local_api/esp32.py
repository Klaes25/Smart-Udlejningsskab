"""MQTT schema 3 fra SmartLocker_V3."""
from datetime import datetime, timezone
import json
import re

from local_api.beskeder import ESP32_TELEMETRI, MAKS_BYTES, Observation, UgyldigBesked

EMNER = (*ESP32_TELEMETRI, "event")
_JOURNAL_ID = re.compile(r"[0-9a-f]{32}")
_MAALETID = {"uptime_ms", "sample_uptime_ms", "sample_unix_s"}


def observation(emne: str, data: dict) -> Observation:
    # Uptime ændres for hver måling. Bevar den i data, men brug indholdet til deduplikering.
    tilstand = json.dumps({felt: vaerdi for felt, vaerdi in data.items() if felt not in _MAALETID}, sort_keys=True)
    return Observation(emne, data, tilstand=tilstand)


def _ugyldigt_tal(vaerdi: str):
    raise UgyldigBesked("Ugyldigt JSON-tal")


def _entydigt_objekt(par):
    data = {}
    for navn, vaerdi in par:
        if navn in data:
            raise UgyldigBesked("Duplikeret JSON-felt")
        data[navn] = vaerdi
    return data


def fortolk(emne: str, payload: bytes, locker_id: str) -> dict:
    if emne not in EMNER or len(payload) > MAKS_BYTES:
        raise UgyldigBesked("Ukendt ESP32-emne eller for stor besked")
    try:
        data = json.loads(payload.decode("utf-8"), parse_constant=_ugyldigt_tal,
                          object_pairs_hook=_entydigt_objekt if emne == "climate" else dict)
    except (ValueError, RecursionError) as fejl:
        raise UgyldigBesked("Ugyldig ESP32-JSON") from fejl
    if (not isinstance(data, dict) or type(data.get("schema")) is not int
            or data["schema"] != 3 or data.get("locker_id") != locker_id
            or not _journal_id(data.get("boot_id"))):
        raise UgyldigBesked("Ugyldigt schema, locker_id eller boot_id")
    if emne == "status" and type(data.get("online")) is not bool:
        raise UgyldigBesked("online skal være boolesk")
    if emne == "state" and any(type(data.get(felt)) is not bool for felt in ("door_known", "door_closed")):
        raise UgyldigBesked("door_known og door_closed skal være booleske")
    if emne == "climate":
        if set(data) - {"schema", "locker_id", "boot_id", "temp_c", "humidity_pct", "sample_uptime_ms", "sample_unix_s"}:
            raise UgyldigBesked("Ukendte klimafelter")
        _maal(data, "temp_c", -40, 80)
        _maal(data, "humidity_pct", 0, 100)
        if "sample_uptime_ms" in data:
            _heltal(data, "sample_uptime_ms", 0, 2**32 - 1)
        if "sample_unix_s" in data:
            _heltal(data, "sample_unix_s", 1704067200, 4102444800)
            if abs(datetime.now(timezone.utc).timestamp() - data["sample_unix_s"]) > 60:
                raise UgyldigBesked("Ugyldig eller udløbet måletid")
    if emne == "event":
        sekvens = data.get("sequence")
        art = data.get("type")
        if (not _journal_id(data.get("event_id")) or type(sekvens) is not int
                or not 1 <= sekvens <= 2**32 - 1
                or not isinstance(art, str) or not re.fullmatch(r"[a-z_]{1,32}", art)):
            raise UgyldigBesked("Ugyldig ESP32-hændelse")
    # Afvis også tal som 1e999, der kan blive infinity under parsing.
    try:
        json.dumps(data, allow_nan=False)
    except ValueError as fejl:
        raise UgyldigBesked("Ugyldigt JSON-tal") from fejl
    return data


def _journal_id(vaerdi) -> bool:
    return isinstance(vaerdi, str) and _JOURNAL_ID.fullmatch(vaerdi) is not None


def _maal(data: dict, felt: str, minimum: int, maksimum: int) -> None:
    vaerdi = data.get(felt)
    if type(vaerdi) not in (int, float) or not minimum <= vaerdi <= maksimum:
        raise UgyldigBesked(f"Ugyldig måling for {felt}")


def _heltal(data: dict, felt: str, minimum: int, maksimum: int) -> None:
    vaerdi = data[felt]
    if type(vaerdi) is not int or not minimum <= vaerdi <= maksimum:
        raise UgyldigBesked(f"Ugyldigt felt {felt}")


def klimaobservation(data: dict, skab: str) -> Observation:
    obs = observation("climate", data)
    uptime = data.get("sample_uptime_ms")
    utc = data.get("sample_unix_s")
    if uptime is None and utc is None:
        return obs
    identitet = f"climate/{skab}/{data['locker_id']}/{data['boot_id']}/{uptime}/{utc}"
    return Observation("climate", data, haendelse_id=identitet, tilstand=obs.tilstand)
