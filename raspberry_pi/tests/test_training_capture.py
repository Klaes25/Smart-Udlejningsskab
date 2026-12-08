from datetime import datetime, timedelta, timezone
import time
from threading import Event
from uuid import uuid4

import pytest
from PIL import Image

from udlaan_ml.training_capture import TrainingCapture, idle_for_training


def job():
    return str(uuid4()), datetime.now(timezone.utc) + timedelta(seconds=20)


def test_idle_requires_fresh_matching_closed_state():
    state = {"phase": "idle", "boot_id": "boot", "door_known": True, "door_closed": True, "storage_ok": True}
    assert idle_for_training((state, 10), "boot", 15)
    assert not idle_for_training((state, 10), "boot", 19)
    assert not idle_for_training((state, 10), "other", 15)
    for override in ({"phase": "awaiting_capture"}, {"door_closed": False}, {"session_id": "active"},
                     {"pending_request_id": "waiting"}):
        assert not idle_for_training(({**state, **override}, 10), "boot", 15)


def test_capture_aborts_if_return_starts(tmp_path):
    service = TrainingCapture("https://example.test/api/pi/haendelser", "fake", opener=object())
    service.jobs.put_nowait(job())
    photo = tmp_path / "fake.jpg"
    Image.new("RGB", (64, 48), "red").save(photo)
    states = iter([True, False])
    service.capture_if_waiting(None, lambda: next(states), photo)
    _, headers, payload = service.results.get_nowait()
    assert headers["Content-Type"] == "application/json"
    assert payload == b'{"error":"busy"}'


def test_upload_retries_identical_jpeg_without_second_capture():
    service = TrainingCapture("https://example.test/api/pi/haendelser", "fake", opener=object())
    current = job()
    captured = Event()
    uploaded = Event()
    calls = []

    def next_job():
        return None if uploaded.is_set() else current

    def request(method, suffix, payload, headers):
        calls.append((method, suffix, payload, headers))
        if len(calls) == 1:
            return 503, b""
        uploaded.set()
        return 204, b""

    class FakeCamera:
        def tag_traeningsbillede(self, path):
            assert not captured.is_set()
            Image.new("RGB", (64, 48), "blue").save(path)
            captured.set()

    service._next = next_job
    service._request = request
    service.start()
    try:
        # Worker only polls; camera is used by the same thread as normal capture.
        assert not captured.is_set()
        for _ in range(50):
            service.capture_if_waiting(FakeCamera(), lambda: True)
            if captured.is_set():
                break
            time.sleep(0.02)
        assert captured.is_set()
        assert uploaded.wait(7)
        assert len(calls) == 2 and calls[0] == calls[1]
        assert calls[0][1] == f"?id={current[0]}"
        assert calls[0][2].startswith(b"\xff\xd8\xff")
    finally:
        service.stop()


@pytest.mark.parametrize("url", ["http://example.test/api/pi/haendelser", "https://foo@example.test/", "https://example.test/?x=1"])
def test_worker_rejects_insecure_or_ambiguous_endpoint(url):
    with pytest.raises(ValueError):
        TrainingCapture(url, "fake", opener=object())
