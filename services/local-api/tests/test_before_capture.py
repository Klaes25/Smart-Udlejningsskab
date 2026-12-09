import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from local_api.cabinet_control import Gateway

SCOPE = dict(schema=3, locker_id="01", boot_id="a"*32, session_id="b"*32)
REQ_ID = "c"*32
CAP_ID = "d"*32


class BeforeAndAfterTest(TestCase):
    def setUp(self):
        self.now = 100
        self.sent = []
        self.calls = []
        patcher = patch("local_api.cabinet_control.time.monotonic", lambda: self.now)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.gateway = Gateway(
            SimpleNamespace(base_topic="udlaansskab/skab1", esp32_topic="locker/01"),
            lambda topic, payload, **kw: self.sent.append((topic, json.loads(payload))),
            self.azure,
        )
        self.gateway.before_enabled = True
        self.gateway.camera_at = 100
        self.gateway.labels = ["lcd", "tom"]
        self.state = dict(SCOPE, session_id="", phase="idle", pending_request_id=REQ_ID,
                          door_known=True, door_closed=True, journal_count=0, light_on=True, simulated=False)
        self.gateway.state = self.state
        self.gateway.state_at = 100
        self.request = dict(schema=3, locker_id="01", boot_id=SCOPE["boot_id"], request_id=REQ_ID,
                            timeout_ms=10000, uid="11:22:33:44", simulated=False)

    def azure(self, body):
        self.calls.append(body["kind"])
        if body["kind"] == "access":
            return dict(SCOPE, request_id=REQ_ID, granted=True, gateway_ready=True, session_saved=True,
                        simulated=False, action="loan")
        if body["kind"] == "plan":
            return dict(capture_id=CAP_ID, expected="tom")
        return dict(capture_id=CAP_ID, candidate_saved=True, outcome=body["result"]["outcome"])

    def test_request_waits_for_matching_saved_before_photo(self):
        g = self.gateway
        g._access(g.epoch, self.now, self.state, self.request)
        topic, before = self.sent.pop()
        self.assertTrue(topic.endswith("/anmodning"))
        g._before_result(g.epoch, dict(before, capture_id="e"*32, ok=True, frame_saved=True))
        g._before_result(g.epoch, dict(before, ok=False))
        self.assertEqual(self.sent, [])
        g._before_result(g.epoch, dict(before, ok=True, frame_saved=True))
        self.assertTrue(self.sent[-1][1]["granted"])
        self.assertEqual(self.calls, ["access"])

    def test_before_never_releases_after_door_state_changes(self):
        g = self.gateway
        g._access(g.epoch, self.now, self.state, self.request)
        _, before = self.sent.pop()
        self.state["door_closed"] = False
        g._before_result(g.epoch, dict(before, ok=True, frame_saved=True))
        self.assertEqual(self.sent, [])

    def test_before_never_releases_on_late_result(self):
        g = self.gateway
        g._access(g.epoch, self.now, self.state, self.request)
        _, before = self.sent.pop()
        self.now += 6
        g.camera_at = self.now
        g._before_result(g.epoch, dict(before, ok=True, frame_saved=True))
        self.assertEqual(self.sent, [])

    def test_after_grace_only_for_matching_active_capture(self):
        g = self.gateway
        request = dict(SCOPE, capture_id=CAP_ID, light_on=True, door_closed=True, simulated=False)
        state = {**self.state, **request, "phase": "awaiting_capture"}
        g.state = state
        self.now = 107
        g._capture(g.epoch, self.now, state, request)
        self.assertIs(self.sent.pop()[1]["ok"], False)
        self.now = 105
        g._capture(g.epoch, self.now, state, request)
        _, dispatched = self.sent.pop()
        self.assertEqual(dispatched["expected"], "tom")
        self.now = 107
        g._capture(g.epoch, self.now, state, request)
        _, retry = self.sent.pop()
        self.assertEqual(retry, dispatched)
        g._result(g.epoch, state, dict(SCOPE, capture_id=CAP_ID, ok=True, frame_saved=True,
                                       frame=f"{CAP_ID}.jpg", outcome="accepted"))
        self.assertEqual(self.sent[-1][1]["outcome"], "accepted")
        self.now = 112.01
        g.state_at = self.now
        g._capture(g.epoch, self.now, state, request)
        self.assertIs(self.sent[-1][1]["ok"], False)
