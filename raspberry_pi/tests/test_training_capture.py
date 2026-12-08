from datetime import datetime, timedelta, timezone
import time
from threading import Event
from uuid import uuid4

import pytest
from PIL import Image

from udlaan_ml.training_capture import TrainingCapture


def job():
    return str(uuid4()), datetime.now(timezone.utc) + timedelta(seconds=20)


def test_queued_verification_takes_priority():
    service = TrainingCapture("https://example.test/api/pi/haendelser", "fake", opener=object())
    capture_id, deadline = job()
    service.jobs.put_nowait((capture_id, deadline))

    class UnusedCamera:
        def tag_traeningsbillede(self, path):
            pytest.fail("Training must not use the camera ahead of queued verification")

    service.capture_if_waiting(UnusedCamera(), lambda: True)
    assert service.results.get_nowait() == (capture_id, {"Content-Type": "application/json"}, b'{"error":"busy"}')


def test_capture_needs_no_cabinet_state_and_keeps_photo_if_verification_arrives():
    service = TrainingCapture("https://example.test/api/pi/haendelser", "fake", opener=object())
    capture_id, deadline = job()
    service.jobs.put_nowait((capture_id, deadline))
    verification = Event()

    class FakeCamera:
        def tag_traeningsbillede(self, path):
            verification.set()
            Image.new("RGB", (64, 48), "red").save(path)

    service.capture_if_waiting(FakeCamera(), verification.is_set)
    received, headers, payload = service.results.get_nowait()
    assert received == capture_id and verification.is_set()
    assert headers["Content-Type"] == "image/jpeg"
    assert payload[:3] == bytes((0xFF, 0xD8, 0xFF))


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
            service.capture_if_waiting(FakeCamera(), lambda: False)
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
