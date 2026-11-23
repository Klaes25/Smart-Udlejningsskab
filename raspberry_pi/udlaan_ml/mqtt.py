"""Valgfri MQTT-publicering: kun test/integration, ikke Azure exactly-once."""
import json
import os


def publicer_haendelse(payload: dict, host: str, port: int, topic: str) -> None:
    if not host or not topic:
        raise ValueError("MQTT-host og topic kræves")
    if host not in {"127.0.0.1", "localhost", "::1"} and os.getenv("MQTT_TLS") != "1":
        raise ValueError("Ekstern MQTT-broker kræver MQTT_TLS=1")
    try:
        import paho.mqtt.client as mqtt
    except ImportError as exc:
        raise RuntimeError("Installer paho-mqtt for MQTT-understøttelse") from exc
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    user = os.getenv("MQTT_USERNAME")
    pwd = os.getenv("MQTT_PASSWORD")
    if user:
        client.username_pw_set(user, pwd)
    if os.getenv("MQTT_TLS") == "1":
        # Systemets CA-certifikater bruges. Sæt evt. miljøvariabel MQTT_CA_CERT.
        client.tls_set(ca_certs=os.getenv("MQTT_CA_CERT") or None)
    client.connect(host, port, keepalive=30)
    client.loop_start()
    try:
        info = client.publish(topic, json.dumps(payload, ensure_ascii=False), qos=1)
        info.wait_for_publish(timeout=5)
        if not info.is_published():
            raise TimeoutError("MQTT-besked blev ikke bekræftet af broker")
    finally:
        client.loop_stop()
        client.disconnect()
