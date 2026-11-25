"""Indstillinger læses fra miljøvariabler. Ingen credentials i koden."""
from dataclasses import dataclass
from pathlib import Path
import os
import re

LOKALE_VAERTER = {"127.0.0.1", "localhost", "::1"}
_GYLDIGT_SKAB = re.compile(r"^[a-z0-9_]{1,32}$")  # MQTT-aftalen: små bogstaver, ingen æøå


@dataclass(frozen=True)
class Indstillinger:
    mqtt_host: str = "localhost"
    mqtt_port: int = 1883
    mqtt_brugernavn: str | None = None
    mqtt_adgangskode: str | None = None
    mqtt_tls: bool = False
    mqtt_ca_cert: str | None = None
    skab: str = "skab1"
    db_sti: Path = Path("data/local_api.db")
    start_mqtt: bool = True

    def __post_init__(self):
        if not _GYLDIGT_SKAB.match(self.skab):
            raise ValueError("SKAB må kun indeholde a-z, 0-9 og _ (1-32 tegn)")
        if self.mqtt_host not in LOKALE_VAERTER and not self.mqtt_tls:
            raise ValueError("Ekstern MQTT-broker kræver MQTT_TLS=1 (ukrypteret kun lokalt)")

    @property
    def base_topic(self) -> str:
        return f"udlaansskab/{self.skab}"

    @classmethod
    def fra_miljoe(cls) -> "Indstillinger":
        return cls(
            mqtt_host=os.getenv("MQTT_HOST", "localhost"),
            mqtt_port=int(os.getenv("MQTT_PORT", "1883")),
            mqtt_brugernavn=os.getenv("MQTT_USERNAME") or None,
            mqtt_adgangskode=os.getenv("MQTT_PASSWORD") or None,
            mqtt_tls=os.getenv("MQTT_TLS") == "1",
            mqtt_ca_cert=os.getenv("MQTT_CA_CERT") or None,
            skab=os.getenv("SKAB", "skab1"),
            db_sti=Path(os.getenv("LOCAL_API_DB", "data/local_api.db")),
            start_mqtt=os.getenv("LOCAL_API_MQTT", "1") != "0",
        )
