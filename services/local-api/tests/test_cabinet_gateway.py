"""Brokerprotokol med autentificerede, simulerede enheder (ingen fysisk lås)."""
import json
import os
from pathlib import Path
from queue import Empty, Queue
import secrets
import shutil
import socket
import subprocess
import time

import httpx
import paho.mqtt.client as mqtt
import pytest

from local_api import database
from local_api.config import Indstillinger
from local_api.mqtt_modtager import MqttModtager

ROOT = Path(__file__).resolve().parents[3]
BOOT = "a" * 32
BASE = {"schema": 3, "locker_id": "01", "boot_id": BOOT}
OUT = "locker/01/"
CAM = "udlaansskab/skab1/kamera/skab/"


@pytest.fixture
def broker(tmp_path):
    binary = os.getenv("TEST_MOSQUITTO") or shutil.which("mosquitto")
    passwd = os.getenv("TEST_MOSQUITTO_PASSWD") or shutil.which("mosquitto_passwd")
    if not binary or not passwd or not shutil.which("openssl"):
        pytest.skip("Mosquitto, mosquitto_passwd og OpenSSL kræves")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    acl = (ROOT / "infra/raspberry-pi/mosquitto/udlaansskab.acl.in").read_text()
    (tmp_path / "acl").write_text(acl.replace("@SKAB@", "skab1").replace("@ESP32_ID@", "01").replace("@ESP32_USER@", "locker-01"))
    users = {name: secrets.token_hex(18) for name in ("pi-local-api", "pi-kamera", "locker-01")}
    for idx, (name, password) in enumerate(users.items()):
        result = subprocess.run([passwd, "-b", *(["-c"] if idx == 0 else []),
                                 str(tmp_path / "passwd"), name, password], capture_output=True)
        assert result.returncode == 0, "Testbrokerens adgangsfil kunne ikke oprettes"
    subprocess.run(["openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", str(tmp_path / "tls.key"), "-out", str(tmp_path / "tls.crt")],
                   check=True, capture_output=True)
    config = tmp_path / "mqtt.conf"
    config.write_text(f"listener {port} 127.0.0.1\nallow_anonymous false\n"
                      f"password_file {tmp_path}/passwd\nacl_file {tmp_path}/acl\n"
                      f"certfile {tmp_path}/tls.crt\nkeyfile {tmp_path}/tls.key\n")
    process = None

    def start():
        nonlocal process
        process = subprocess.Popen([binary, "-c", str(config)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if process.poll() is not None:
                pytest.fail(process.stderr.read().decode())
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    return
            except OSError:
                time.sleep(0.05)
        pytest.fail("Testbroker startede ikke")

    def stop():
        if process and process.poll() is None:
            process.terminate()
            process.wait(5)
        if process and process.stderr:
            process.stderr.close()

    start()
    try:
        yield port, users, str(tmp_path / "tls.crt"), stop, start
    finally:
        stop()


def test_v3_mqtt_broker_recovery_access_capture_and_reconnect(tmp_path, broker):
    port, users, certificate, stop_broker, start_broker = broker
    web = os.getenv("CABINET_TEST_WEB_URL")
    ind = Indstillinger(mqtt_host="127.0.0.1", mqtt_port=port, mqtt_tls=True, mqtt_ca_cert=certificate,
                        mqtt_brugernavn="pi-local-api", mqtt_adgangskode=users["pi-local-api"],
                        central_api_url=f"{web or 'http://127.0.0.1'}/api/pi/haendelser",
                        central_api_token=os.getenv("CABINET_TEST_TOKEN") if web else "only-in-test",
                        cabinet_control=True, db_sti=tmp_path / "gateway.sqlite3")
    database.opret(ind.db_sti)
    receiver = MqttModtager(ind)
    assert receiver.gateway
    reply_queue = Queue()
    camera_queue = Queue()
    session = "c" * 32
    recovery = "d" * 32
    capture = "e" * 32
    journal = set()
    airplane = False
    reconciled = False
    committed = set()
    granted_action = "loan"

    def fixture(action):
        return subprocess.run(["node", "--disable-warning=ExperimentalWarning",
                               str(ROOT / "apps/web/tests/cabinet-mqtt-fixture.ts"), action],
                              capture_output=True)

    def azure(body):
        if airplane:
            raise httpx.ConnectError("simulated outage")
        if web:
            result = receiver.gateway._http(body)
            if body["kind"] == "journal":
                e = body["event"]
                journal.add(e["event_id"])
                if result.get("committed"):
                    committed.add((granted_action, e["event_id"]))
            return result
        if body["kind"] == "sync":
            s = body["state"]
            return {"recovery": {**BASE, "recovery_id": recovery, "session_id": "", "confirmed": True}
                    if reconciled and s["phase"] == "recovery" and s["journal_count"] == 0 else None}
        if body["kind"] == "journal":
            e = body["event"]
            journal.add(e["event_id"])
            is_confirmation = e["type"] == "session_confirmed"
            if is_confirmation:
                committed.add((granted_action, e["event_id"]))
            return {**BASE, "event_id": e["event_id"], "stored": True, "committed": is_confirmation, "cloud_synced": True}
        if body["kind"] == "access":
            r = body["request"]
            reply = {**BASE, "request_id": r["request_id"], "granted": r["uid"] == "11:22:33:44"}
            if reply["granted"]:
                reply.update(session_id=session, action=granted_action, gateway_ready=True, session_saved=True, simulated=False)
            return reply
        if body["kind"] == "plan":
            return {"capture_id": capture, "expected": "tom" if granted_action == "loan" else "usb_stik"}
        assert body["kind"] == "capture"
        return {"capture_id": capture, "candidate_saved": True, "outcome": body["result"]["outcome"]}

    receiver.gateway.request = azure

    def client(name, topics, output):
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=name + "-simulation")
        c.username_pw_set(name, users[name])
        c.tls_set(ca_certs=certificate)
        c.on_connect = lambda conn, *args: conn.subscribe(topics)
        c.on_message = lambda *args: output.put((args[-1].topic, json.loads(args[-1].payload)))
        c.connect("127.0.0.1", port)
        c.loop_start()
        return c

    cb = client("locker-01", [(OUT + name, 1) for name in (
        "event/ack", "recovery/resolve", "access/decision", "capture/done", "session/result")], reply_queue)
    cam = client("pi-kamera", [(CAM + "anmodning", 1)], camera_queue)
    receiver.start()
    uptime = 10

    def send(c, topic, body, retained=False):
        c.publish(topic, json.dumps(body), qos=1, retain=retained).wait_for_publish(3)

    def state(**extra):
        nonlocal uptime
        uptime += 1
        data = {**BASE, "phase": "idle", "session_id": "", "recovery_id": "", "capture_id": "",
                "pending_request_id": "", "journal_count": 0, "door_known": True, "door_closed": True,
                "storage_ok": True, "lock_ready": True, "light_on": False, "simulated": False, "uptime_ms": uptime}
        send(cb, OUT + "state", {**data, **extra}, retained=True)

    def pick(q, topic, predicate=lambda reply: True, timeout=7):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            try:
                got, reply = q.get(timeout=max(0.001, until - time.monotonic()))
            except Empty:
                break
            if got == topic and predicate(reply):
                return reply
        raise Empty(topic)

    def event(sequence, kind="door_closed", **extra):
        return {**BASE, "type": kind, "event_id": f"{sequence:032x}", "sequence": sequence,
                "uptime_ms": uptime, "detail": "", "session_id": "", "capture_id": "", "request_id": "",
                "uid": "", "door_closed": True, "simulated": False, **extra}

    def journal_and_wait(entry):
        send(cb, OUT + "event", entry)
        return pick(reply_queue, OUT + "event/ack", lambda ack: ack["event_id"] == entry["event_id"])

    def scan(value, number):
        request_id = f"{number:032x}"
        state(pending_request_id=request_id)
        send(cb, OUT + "access/request", {**BASE, "request_id": request_id, "uid": value,
                                          "timeout_ms": 10000, "simulated": False})
        return request_id

    try:
        for _ in range(60):
            if receiver.forbundet and cam.is_connected() and cb.is_connected():
                break
            time.sleep(0.05)
        # Camera cannot publish a decision even on an authenticated TLS connection.
        send(cam, OUT + "access/decision", {"granted": True})
        with pytest.raises(Empty):
            pick(reply_queue, OUT + "access/decision", timeout=0.3)
        send(cb, OUT + "status", {**BASE, "online": True}, retained=True)
        for count in range(11, 0, -1):
            state(phase="recovery", recovery_id=recovery, journal_count=count)
            e = event(count)
            send(cb, OUT + "event", e)
            pick(reply_queue, OUT + "event/ack", lambda ack: ack["event_id"] == e["event_id"])
        assert len(journal) == 11
        state(phase="recovery", recovery_id=recovery)
        with pytest.raises(Empty):
            pick(reply_queue, OUT + "recovery/resolve", timeout=0.35)
        if web:
            for _ in range(25):
                result = fixture("reconcile")
                if result.returncode == 0:
                    break
                assert result.returncode == 2, result.stderr.decode()
                time.sleep(0.1)
            assert result.returncode == 0
        else:
            reconciled = True
        assert pick(reply_queue, OUT + "recovery/resolve")["recovery_id"] == recovery
        state()
        journal_and_wait(event(12, "recovery_resolved"))

        # No camera heartbeat: access is denied even with a valid card.
        scan("11:22:33:44", 100)
        assert not pick(reply_queue, OUT + "access/decision")["granted"]
        send(cam, CAM + "klar", {"ready": True, "labels": ["tom", "usb_stik"]})
        scan("AA:BB:CC:DD", 101)
        assert not pick(reply_queue, OUT + "access/decision")["granted"]

        for i, action in enumerate(("loan", "return"), 110):
            granted_action = action
            capture = f"{i:032x}"
            send(cam, CAM + "klar", {"ready": True, "labels": ["tom", "usb_stik"]})
            request_id = scan("11:22:33:44", i)
            decision = pick(reply_queue, OUT + "access/decision")
            assert decision["action"] == action
            session = decision["session_id"]
            for offset, kind in enumerate(("unlock_authorized", "door_opened", "door_closed", "capture_planned")):
                journal_and_wait(event(i * 10 + offset, kind, session_id=session, request_id=request_id, uid="11:22:33:44",
                                       capture_id=capture if kind == "capture_planned" else "",
                                       detail=action if kind == "unlock_authorized" else "", door_closed=kind != "door_opened"))
            state(phase="awaiting_capture", session_id=session, capture_id=capture, light_on=True)
            scope = {**BASE, "session_id": session, "capture_id": capture}
            send(cb, OUT + "capture/request", {**scope, "light_on": True, "door_closed": True, "simulated": False})
            assert pick(camera_queue, CAM + "anmodning")["expected"] == ("tom" if action == "loan" else "usb_stik")
            send(cam, CAM + "resultat", {**scope, "ok": True, "frame_saved": True,
                                         "frame": f"{capture}.jpg", "outcome": "accepted"})
            assert pick(reply_queue, OUT + "capture/done")["frame_saved"]
            assert pick(reply_queue, OUT + "session/result")["candidate_saved"]
            state(phase="awaiting_result", session_id=session, capture_id=capture)
            if web:  # Retry even if capture/done arrived before a lost session/result.
                assert pick(reply_queue, OUT + "session/result")["candidate_saved"]
            confirmed = event(i * 10 + 4, "session_confirmed", session_id=session, request_id=request_id,
                              uid="11:22:33:44", capture_id=capture, detail="accepted")
            for _ in range(2):
                assert journal_and_wait(confirmed)["committed"]
        assert len(committed) == 2

        # Lose Internet while MQTT stays up. The event stays in SQLite
        # and firmware must replay the same ID; nothing is falsely acknowledged.
        airplane = True
        send(cam, CAM + "klar", {"ready": True, "labels": ["tom", "usb_stik"]})
        failed_request = scan("11:22:33:44", 149)
        with pytest.raises(Empty):
            pick(reply_queue, OUT + "access/decision", lambda reply: reply["request_id"] == failed_request, timeout=0.4)
        lost = event(150)
        send(cb, OUT + "event", lost)
        with pytest.raises(Empty):
            pick(reply_queue, OUT + "event/ack", timeout=0.4)
        airplane = False
        stop_broker()
        # Prevent a transport publication racing the old MQTT session at restart.
        deadline = time.monotonic() + 4
        while receiver.forbundet and time.monotonic() < deadline:
            time.sleep(0.05)
        assert not receiver.forbundet
        start_broker()
        deadline = time.monotonic() + 8
        while not (receiver.forbundet and cb.is_connected() and cam.is_connected()) and time.monotonic() < deadline:
            time.sleep(0.05)
        assert receiver.forbundet and cb.is_connected() and cam.is_connected()
        send(cb, OUT + "event", lost)
        assert pick(reply_queue, OUT + "event/ack", lambda ack: ack["event_id"] == lost["event_id"])["stored"]
        if web:
            completed = fixture("check")
            assert completed.returncode == 0, completed.stderr.decode()
    finally:
        receiver.stop()
        for c in (cb, cam):
            c.disconnect()
            c.loop_stop()
