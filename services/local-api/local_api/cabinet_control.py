"""Schema 3 gateway. MQTT is local, durable decisions and loan commits are in Azure."""
import json
import logging
import os
from queue import Empty, Full, Queue
import re
import ssl
import threading
import time
from urllib.parse import urljoin

import httpx

log = logging.getLogger(__name__)
ESP_TOPICS = ("access/request", "capture/request")
CAMERA_TOPICS = ("kamera/skab/klar", "kamera/skab/resultat")
ID = re.compile(r"[0-9a-f]{32}")
LABEL = re.compile(r"[A-Za-z0-9_-]{1,64}")
UID = re.compile(r"[0-9A-F]{2}(?::[0-9A-F]{2}){3}(?:(?::[0-9A-F]{2}){3}){0,2}")
OUTCOMES = {"accepted", "wrong_item", "uncertain", "error"}
CAMERA_READY_MAX_AGE = 6
CAPTURE_HEARTBEAT_GRACE = 12


def valid(pattern, value) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def message(payload) -> dict:
    if len(payload) > 4096:
        return {}
    try:
        item = json.loads(payload)
    except (ValueError, RecursionError):
        return {}
    return item if isinstance(item, dict) else {}


class Gateway:
    def __init__(self, ind, publish, request=None):
        self.ind = ind
        self.publish = publish
        self.http = None
        if request is None:
            verify = ssl.create_default_context(cafile=ind.central_api_ca_cert)
            self.http = httpx.Client(verify=verify, follow_redirects=False, timeout=2.5,
                                    headers={"Authorization": f"Bearer {ind.central_api_token}"})
        self.request = request or self._http
        self.queue = Queue(maxsize=32)
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._run, name="cabinet-control", daemon=True)
        self.lock = threading.RLock()
        self.epoch = 0
        self.connected = False
        self.boot = None
        self.state = {}
        self.state_at = 0.0
        self.labels = []
        self.camera_at = 0.0
        self.awaiting = None
        self.before_enabled = os.getenv('CABINET_BEFORE_CAPTURE') == '1'
        self.before = None

    def _http(self, body):
        path = urljoin(self.ind.central_api_url, "./skabsstyring")
        response = self.http.post(path, json=body)
        response.raise_for_status()
        data = message(response.content)
        if not data:
            raise ValueError("Ugyldigt svar fra skabsstyring")
        return data

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.thread.is_alive():
            self.thread.join()
        if self.http:
            self.http.close()

    def connection(self, online):
        with self.lock:
            self.epoch += 1
            self.connected = online
            self.boot = None
            self.state = {}
            self.labels = []
            self.awaiting = None
            self.before = None

    def observe(self, topic, data):
        with self.lock:
            if topic == "status":
                boot = data["boot_id"] if data.get("online") is True else None
                if self.boot != boot or boot is None:
                    self.state = {}
                    self.awaiting = None
                    self.before = None
                self.boot = boot
            elif data["boot_id"] == self.boot and all(key in data for key in ("phase", "journal_count", "uptime_ms")):
                self.state = data
                self.state_at = time.monotonic()

    def enqueue(self, topic, data, retained=False):
        if retained:
            return False
        with self.lock:
            if topic == CAMERA_TOPICS[0]:
                labels = data.get("labels")
                if (data.get("ready") is True and isinstance(labels, list) and 0 < len(labels) <= 32
                        and all(valid(LABEL, label) for label in labels)):
                    self.labels = labels
                    self.camera_at = time.monotonic()
                return False
            if topic in ESP_TOPICS and (data.get("schema") != 3 or data.get("locker_id") != self.ind.esp32_locker_id
                                        or not valid(ID, data.get("boot_id"))):
                return False
            try:
                self.queue.put_nowait((self.epoch, time.monotonic(), topic, data))
                return True
            except Full:
                # The ESP32 repeats outstanding requests/events; never ACK an overflow.
                return False

    def _run(self):
        next_sync = time.monotonic()
        while not self.stop_event.is_set():
            if time.monotonic() >= next_sync:
                self._handle_safely(self.epoch, time.monotonic(), "sync", {})
                next_sync = time.monotonic() + 2.0
            try:
                item = self.queue.get(timeout=0.25)
            except Empty:
                continue
            self._handle_safely(*item)

    def _handle_safely(self, epoch, arrived, topic, data):
        try:
            self.handle(epoch, arrived, topic, data)
        except (httpx.HTTPError, ValueError) as error:
            log.info("Skabsstyring midlertidigt uafklaret (%s, %s)", topic, type(error).__name__)
        except Exception:
            log.exception("Skabsstyring fejlede på %s", topic)

    def _fresh_state(self):
        if self.state and time.monotonic() - self.state_at <= 8:
            return self.state
        return {}

    def _send(self, suffix, data, qos=0):
        self.publish(f"{self.ind.esp32_topic}/{suffix}", json.dumps(data), qos=qos, retain=False)

    def handle(self, epoch, arrived, topic, data):
        with self.lock:
            if epoch != self.epoch or not self.connected:
                return
            state = self._fresh_state()
        if topic == "event":
            reply = self.request({"kind": "journal", "event": data})
            with self.lock:
                if (epoch == self.epoch and reply.get("schema") == 3 and reply.get("stored") is True
                        and reply.get("cloud_synced") is True and type(reply.get("committed")) is bool
                        and all(reply.get(k) == data[k] for k in ("locker_id", "boot_id", "event_id"))):
                    self._send("event/ack", reply, qos=1)
            return
        if not state:
            return
        if topic == "sync":
            response = self.request({"kind": "sync", "state": state})
            recovery, result = response.get("recovery"), response.get("result")
            with self.lock:
                latest = self._fresh_state()
                if (epoch == self.epoch and isinstance(recovery, dict) and recovery.get("confirmed") is True
                        and recovery.get("schema") == 3 and latest.get("phase") == "recovery"
                        and latest.get("journal_count") == 0 and latest.get("door_known") is True
                        and latest.get("door_closed") is True and latest.get("storage_ok") is True
                        and valid(ID, latest.get("recovery_id"))
                        and all(recovery.get(k) == latest.get(k) for k in ("locker_id", "boot_id", "session_id", "recovery_id"))):
                    self._send("recovery/resolve", recovery)
                if (epoch == self.epoch and isinstance(result, dict) and result.get("candidate_saved") is True
                        and result.get("schema") == 3 and latest.get("phase") == "awaiting_result"
                        and latest.get("door_closed") is True and result.get("outcome") in OUTCOMES
                        and all(result.get(k) == latest.get(k) for k in ("locker_id", "boot_id", "session_id", "capture_id"))):
                    self._send("session/result", result)
        elif topic == ESP_TOPICS[0]:
            self._access(epoch, arrived, state, data)
        elif topic == ESP_TOPICS[1]:
            self._capture(epoch, arrived, state, data)
        elif topic == CAMERA_TOPICS[1]:
            if data.get("stage") == "before":
                self._before_result(epoch, data)
            else:
                self._result(epoch, state, data)

    def _access(self, epoch, arrived, state, data):
        request_id = data.get("request_id")
        if (state["boot_id"] != data["boot_id"] or data.get("timeout_ms") != 10000
                or state.get("pending_request_id") != request_id or not valid(ID, request_id)
                or not valid(UID, data.get("uid")) or type(data.get("simulated")) is not bool
                or time.monotonic() - arrived >= 3):
            return
        base = {k: data[k] for k in ("schema", "locker_id", "boot_id", "request_id")}
        with self.lock:
            labels = self.labels if time.monotonic() - self.camera_at <= CAMERA_READY_MAX_AGE else []
        if not labels:
            with self.lock:
                if epoch == self.epoch:
                    self._send("access/decision", {**base, "granted": False})
            return
        reply = self.request({"kind": "access", "state": state, "request": data, "camera_labels": labels})
        with self.lock:
            latest = self._fresh_state()
            if (epoch != self.epoch or time.monotonic() - arrived >= 6 or latest.get("boot_id") != data["boot_id"]
                    or latest.get("pending_request_id") != request_id
                    or any(reply.get(k) != v for k, v in base.items())):
                return
            if (reply.get("granted") is True and valid(ID, reply.get("session_id"))
                    and reply.get("gateway_ready") is True and reply.get("session_saved") is True
                    and reply.get("simulated") is False and reply.get("action") in ("loan", "return")
                    and latest.get("phase") == "idle" and latest.get("journal_count") == 0
                    and latest.get("door_closed") is True
                    and time.monotonic() - self.camera_at <= CAMERA_READY_MAX_AGE):
                if not self.before_enabled:
                    self._send("access/decision", {**reply, "camera_ready": True})
                    return
                before = {k: reply[k] for k in ("schema", "locker_id", "boot_id", "session_id")}
                before.update(capture_id=request_id, stage="before")
                if not self.before or self.before[0] != before:
                    self.before = (before, reply, time.monotonic(), False)
                elif self.before[3]:
                    self._send("access/decision", {**reply, "camera_ready": True})
                    return
                if time.monotonic() - self.before[2] < 6:
                    self.publish(f"{self.ind.base_topic}/kamera/skab/anmodning",
                                 json.dumps(before), qos=0, retain=False)
            elif reply.get("granted") is False:
                self._send("access/decision", {**base, "granted": False})

    def _before_result(self, epoch, data):
        with self.lock:
            if epoch != self.epoch or not self.before:
                return
            scope, decision, started, completed = self.before
            latest = self._fresh_state()
            if (completed or time.monotonic() - started >= 6
                    or any(data.get(k) != v for k, v in scope.items())
                    or latest.get("boot_id") != scope["boot_id"]
                    or latest.get("pending_request_id") != scope["capture_id"]
                    or latest.get("phase") != "idle" or latest.get("door_known") is not True
                    or latest.get("door_closed") is not True or latest.get("light_on") is not True
                    or latest.get("simulated") is not False or latest.get("journal_count") != 0
                    or time.monotonic() - self.camera_at > CAMERA_READY_MAX_AGE):
                return
            if data.get("ok") is not True or data.get("frame_saved") is not True:
                log.warning("Førbillede mislykkedes; afventer nyt billedforsøg")
                return
            self.before = (scope, decision, started, True)
            self._send("access/decision", {**decision, "camera_ready": True})

    def _capture(self, epoch, arrived, state, data):
        capture = data.get("capture_id")
        scope = ("boot_id", "session_id", "capture_id")
        if (state.get("phase") != "awaiting_capture" or not all(state.get(k) == data.get(k) for k in scope)
                or not valid(ID, capture) or not valid(ID, data.get("session_id"))
                or data.get("light_on") is not True or data.get("door_closed") is not True
                or data.get("simulated") is not False or time.monotonic() - arrived >= 3):
            return
        base = {k: data[k] for k in ("schema", "locker_id", *scope)}
        plan = self.request({"kind": "plan", "state": state})
        expected = plan.get("expected")
        with self.lock:
            latest = self._fresh_state()
            if (epoch != self.epoch or latest.get("phase") != "awaiting_capture"
                    or not all(latest.get(k) == base[k] for k in scope) or plan.get("capture_id") != capture):
                return
            # The camera's heartbeat pauses while it takes and classifies a frame.
            # A retry of a capture already sent to the camera gets a longer grace.
            age = time.monotonic() - self.camera_at
            max_age = CAPTURE_HEARTBEAT_GRACE if self.awaiting == base else CAMERA_READY_MAX_AGE
            if age > max_age or expected not in self.labels:
                log.warning("Skabsbillede afvist: kamera-status %.1f sek. (maks. %s), klasse tilgængelig: %s",
                            age, max_age, expected in self.labels)
                self._send("capture/done", {**base, "ok": False})
                return
            self.awaiting = base
            self.publish(f"{self.ind.base_topic}/kamera/skab/anmodning",
                         json.dumps({**base, "expected": expected}), qos=0, retain=False)

    def _result(self, epoch, state, data):
        scope = ("boot_id", "session_id", "capture_id")
        with self.lock:
            base = self.awaiting
        if (not base or state.get("phase") != "awaiting_capture"
                or not all(data.get(k) == v for k, v in base.items())
                or not all(state.get(k) == base[k] for k in scope)):
            return
        if data.get("ok") is False:
            with self.lock:
                if epoch == self.epoch:
                    self._send("capture/done", {**base, "ok": False})
            return
        if (data.get("ok") is not True or data.get("frame_saved") is not True
                or data.get("outcome") not in OUTCOMES or data.get("frame") != f"{base['capture_id']}.jpg"):
            return
        result = {k: data[k] for k in ("capture_id", "outcome", "frame")}
        saved = self.request({"kind": "capture", "state": state, "result": result})
        with self.lock:
            latest = self._fresh_state()
            if (epoch == self.epoch and latest.get("phase") == "awaiting_capture"
                    and all(latest.get(k) == base[k] for k in scope)
                    and saved.get("candidate_saved") is True and saved.get("outcome") == result["outcome"]
                    and saved.get("capture_id") == result["capture_id"]):
                self._send("capture/done", {**base, "ok": True, "frame_saved": True})
                self._send("session/result", {**base, "outcome": saved["outcome"], "candidate_saved": True})
