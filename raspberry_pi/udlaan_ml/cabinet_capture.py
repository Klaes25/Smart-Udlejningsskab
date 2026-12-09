"""En frisk SmartLocker V3-scanning registrerer kun billede og klassifikation."""
import json
import logging
import math
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from udlaan_ml.decision import TOM_KLASSE

ID = re.compile(r"[0-9a-f]{32}")
SCOPE = ("schema", "locker_id", "boot_id", "session_id", "capture_id")
log = logging.getLogger(__name__)


def capture_request(payload, locker_id, labels):
    if len(payload) > 1024:
        return None
    try:
        data = json.loads(payload)
    except (ValueError, RecursionError):
        return None
    if (not isinstance(data, dict) or set(data) != {*SCOPE, "expected"}
            or data["schema"] != 3 or data["locker_id"] != locker_id
            or not all(isinstance(data[k], str) and ID.fullmatch(data[k]) for k in SCOPE[2:])
            or data["expected"] not in labels):
        return None
    return data


def capture(directory: Path, camera, model, data: dict, still_current, threshold: float) -> dict:
    scope = {k: data[k] for k in SCOPE}
    def fail(reason):
        log.warning("Efterbillede mislykkedes: %s", reason)
        return {**scope, "ok": False}

    if not camera:
        return fail("kamera ikke tilgængeligt")
    if not still_current():
        return fail("skabstilstand ugyldig før optagelse")
    capture_id = data["capture_id"]
    directory.mkdir(parents=True, exist_ok=True)
    frame = directory / f"{capture_id}.jpg"
    record = directory / f"{capture_id}.json"
    if record.exists():
        previous = json.loads(record.read_text())
        if previous.get("request") == data and frame.is_file() and frame.stat().st_size:
            return previous["response"]
        return fail("tidligere billede eller anmodning matcher ikke")

    if not (0 <= threshold <= 1) or TOM_KLASSE not in model.labels:
        return fail("ugyldig modelkonfiguration")
    with NamedTemporaryFile(dir=directory, suffix=".jpg") as temporary:
        camera.tag_billede(Path(temporary.name))
        if not Path(temporary.name).stat().st_size:
            return fail("tom billedfil")
        if not still_current():
            return fail("skabstilstand ændret under optagelse")
        prediction = model.forudsig(Path(temporary.name))
        if not still_current():
            return fail("skabstilstand ændret under klassifikation")
        if not math.isfinite(prediction.score) or not 0 <= prediction.score <= 1:
            return fail("ugyldig modelscore")
        with open(temporary.name, "rb") as source, frame.open("wb") as target:
            target.write(source.read())
            target.flush()
            os.fsync(target.fileno())

    result = "uncertain" if prediction.score < threshold else (
        "accepted" if prediction.label == data["expected"] else "wrong_item"
    )
    response = {**scope, "ok": True, "frame_saved": True, "frame": frame.name, "outcome": result}
    with NamedTemporaryFile(dir=directory, mode="w", delete=False) as pending:
        json.dump({"request": data, "response": response}, pending)
        pending.flush()
        os.fsync(pending.fileno())
    os.replace(pending.name, record)
    fd = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return response


def before_request(payload, locker_id):
    if len(payload) > 1024:
        return None
    try:
        data = json.loads(payload)
    except (ValueError, RecursionError):
        return None
    if (not isinstance(data, dict) or set(data) != {*SCOPE, "stage"}
            or data["stage"] != "before" or data["schema"] != 3 or data["locker_id"] != locker_id
            or not all(isinstance(data[k], str) and ID.fullmatch(data[k]) for k in SCOPE[2:])):
        return None
    return data


def capture_before(directory: Path, camera, data, still_current):
    scope = {k: data[k] for k in (*SCOPE, "stage")}
    failed = {**scope, "ok": False}
    if not camera or not still_current():
        return failed
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    frame = directory / f"{data['session_id']}.jpg"
    saved = {**scope, "ok": True, "frame_saved": True}
    if frame.is_file() and frame.stat().st_size:
        return saved
    # Keep a bounded, local history. Only rotate files produced by this function.
    previous = sorted((p for p in directory.glob("*.jpg") if ID.fullmatch(p.stem)),
                      key=lambda p: p.stat().st_mtime, reverse=True)
    for old in previous[19:]:
        old.unlink()
    with NamedTemporaryFile(dir=directory, suffix=".tmp.jpg") as temporary:
        camera.tag_billede(Path(temporary.name))
        if not still_current() or not 0 < Path(temporary.name).stat().st_size <= 2 * 1024 * 1024:
            return failed
        with NamedTemporaryFile(dir=directory, suffix=".pending", delete=False) as pending:
            try:
                pending.write(Path(temporary.name).read_bytes())
                pending.flush()
                os.fsync(pending.fileno())
                if not still_current():
                    return failed
                os.replace(pending.name, frame)
                fd = os.open(directory, os.O_DIRECTORY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            finally:
                Path(pending.name).unlink(missing_ok=True)
    return saved
