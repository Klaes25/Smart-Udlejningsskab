from pathlib import Path
from types import SimpleNamespace

from udlaan_ml.cabinet_capture import capture


def test_v3_camera_saves_the_real_frame_before_receipt_and_replays(tmp_path):
    scope = {"schema": 3, "locker_id": "01", "boot_id": "a" * 32,
             "session_id": "b" * 32, "capture_id": "c" * 32}
    calls = []

    def frame(path: Path):
        calls.append(path)
        path.write_bytes(b"isolated test frame")

    request = {**scope, "expected": "tom"}
    camera = SimpleNamespace(tag_billede=frame)
    model = SimpleNamespace(labels=["tom", "usb_stik"],
                            forudsig=lambda path: SimpleNamespace(label="tom", score=0.95))
    assert capture(tmp_path, None, model, request, lambda: True, 0.85) == {**scope, "ok": False}
    accepted = capture(tmp_path, camera, model, request, lambda: True, 0.85)
    assert accepted["frame_saved"] and accepted["outcome"] == "accepted"
    assert (tmp_path / accepted["frame"]).read_bytes() == b"isolated test frame"
    assert capture(tmp_path, camera, model, request, lambda: True, 0.85) == accepted
    assert len(calls) == 1
    assert capture(tmp_path, camera, model, {**request, "expected": "usb_stik"}, lambda: True, 0.85)["ok"] is False
    assert capture(tmp_path, camera, model, request, lambda: False, 0.85)["ok"] is False
