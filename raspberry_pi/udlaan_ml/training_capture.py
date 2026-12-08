"""Opt-in træningsfotos i kameraets egen proces. Kun netværk kører i baggrundstråden."""
from datetime import datetime, timezone
from http.client import HTTPException
from pathlib import Path
from queue import Empty, Full, Queue
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, Request, build_opener
from uuid import UUID
import json
import logging
import os
import ssl

MAX_JPEG = 1024 * 1024
log = logging.getLogger(__name__)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def idle_for_training(state, boot, now):
    if not state or not boot:
        return False
    data, received = state
    return (0 <= now - received <= 8 and data.get("boot_id") == boot and data.get("phase") == "idle"
            and data.get("storage_ok") is True and data.get("door_known") is True
            and data.get("door_closed") is True and not data.get("session_id")
            and not data.get("pending_request_id"))


class TrainingCapture:
    def __init__(self, base_url, token, ca=None, opener=None):
        parts = urlsplit(base_url)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError("AI-træning kræver en ren HTTPS-adresse til central API")
        if not token:
            raise ValueError("AI-træning kræver Pi'ens centrale API-token")
        self.url = urljoin(base_url, "./ai-traening")
        self.token = token
        self.opener = opener or build_opener(ProxyHandler({}), NoRedirect(),
                                            HTTPSHandler(context=ssl.create_default_context(cafile=ca)))
        self.jobs = Queue(maxsize=1)
        self.results = Queue(maxsize=1)
        self.stop_event = Event()
        self.thread = Thread(target=self._work, name="training-photo-http", daemon=True)

    @classmethod
    def from_env(cls):
        if os.getenv("CAMERA_TRAINING") != "1":
            return None
        return cls(os.getenv("CENTRAL_API_URL", ""), os.getenv("CENTRAL_API_TOKEN", ""),
                   os.getenv("CENTRAL_API_CA_CERT") or None)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        self.thread.join(timeout=3)

    def _request(self, method, suffix="", payload=None, headers=None):
        request = Request(self.url + suffix, data=payload, method=method,
                          headers={"Authorization": f"Bearer {self.token}", **(headers or {})})
        try:
            with self.opener.open(request, timeout=2.5) as response:
                return response.status, response.read(1025)
        except HTTPError as exc:
            with exc:
                return exc.code, b""
        except (URLError, OSError, HTTPException):
            return 0, b""

    def _next(self):
        status, content = self._request("GET")
        if status != 200 or len(content) > 1024:
            if status in {401, 403, 404, 429}:
                self.stop_event.wait(15)
            return None
        try:
            values = json.loads(content)
            capture_id = str(UUID(values["id"]))
            deadline = datetime.fromisoformat(values["expiresAt"].replace("Z", "+00:00"))
            seconds = (deadline - datetime.now(timezone.utc)).total_seconds()
            if 0 < seconds <= 35 and values["id"] == capture_id:
                return capture_id, deadline
        except (TypeError, ValueError, KeyError, AttributeError, RecursionError):
            pass
        return None

    def _work(self):
        current = None
        result = None
        while not self.stop_event.is_set():
            if current is None:
                current = self._next()
                if current is not None:
                    try:
                        self.jobs.put_nowait(current)
                    except Full:
                        current = None
            if current is not None:
                if datetime.now(timezone.utc) >= current[1]:
                    current, result = None, None
                else:
                    if result is None:
                        try:
                            candidate = self.results.get_nowait()
                            if candidate[0] == current[0]:
                                result = candidate
                        except Empty:
                            pass
                    if result is not None:
                        capture_id, headers, payload = result
                        status, _ = self._request("POST", f"?id={capture_id}", payload, headers)
                        # No retry of malformed/revoked/expired jobs. Network, upstream
                        # errors and rate limiting keep the SAME bytes, not a reshoot.
                        if status in {200, 204, 400, 401, 403, 404, 409, 413, 415, 422, 507}:
                            current, result = None, None
            self.stop_event.wait(1.7)

    def capture_if_waiting(self, camera, safe, test_image=None):
        """Kaldes kun fra kameraets hovedløkke, efter dens almindelige MQTT-kø."""
        try:
            capture_id, deadline = self.jobs.get_nowait()
        except Empty:
            return
        if datetime.now(timezone.utc) >= deadline:
            return
        if not safe():
            payload, headers = b'{"error":"busy"}', {"Content-Type": "application/json"}
        else:
            try:
                with TemporaryDirectory(prefix="udlaansskab-training-") as directory:
                    path = Path(directory) / "photo.jpg"
                    if test_image:
                        path = test_image
                    else:
                        camera.tag_traeningsbillede(path)
                    with path.open("rb") as image:
                        payload = image.read(MAX_JPEG + 1)
                if len(payload) > MAX_JPEG or not payload.startswith(b"\xff\xd8\xff"):
                    raise ValueError("Ugyldig kamerafil")
                if not safe():
                    payload, headers = b'{"error":"busy"}', {"Content-Type": "application/json"}
                else:
                    headers = {"Content-Type": "image/jpeg",
                               "X-Captured-At": datetime.now(timezone.utc).isoformat()}
            except Exception:
                log.warning("Træningsfoto kunne ikke optages")
                payload, headers = b'{"error":"camera"}', {"Content-Type": "application/json"}
        try:
            self.results.put_nowait((capture_id, headers, payload))
        except Full:
            log.warning("Træningsfoto kunne ikke køes til upload")
