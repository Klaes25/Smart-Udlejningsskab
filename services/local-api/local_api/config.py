"""Indstillinger læses fra miljøvariabler. Ingen credentials i koden."""
from dataclasses import dataclass, field
from urllib.parse import urlsplit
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
    mqtt_adgangskode: str | None = field(default=None, repr=False)
    mqtt_tls: bool = False
    mqtt_ca_cert: str | None = None
    skab: str = "skab1"
    db_sti: Path = Path("data/local_api.db")
    start_mqtt: bool = True
    central_api_url: str | None = None   # None = ingen videresendelse, hændelser venter i udbakken
    central_api_token: str | None = field(default=None, repr=False)
    central_api_ca_cert: str | None = None
    central_api_schema3: bool = True
    videresend_interval: float = 5.0
    esp32_locker_id: str = "01"
    cabinet_control: bool = False

    def __post_init__(self):
        if not _GYLDIGT_SKAB.fullmatch(self.skab):
            raise ValueError("SKAB må kun indeholde a-z, 0-9 og _ (1-32 tegn)")
        if not _GYLDIGT_SKAB.fullmatch(self.esp32_locker_id):
            raise ValueError("ESP32_LOCKER_ID må kun indeholde a-z, 0-9 og _ (1-32 tegn)")
        if self.mqtt_host not in LOKALE_VAERTER and not self.mqtt_tls:
            raise ValueError("Ekstern MQTT-broker kræver MQTT_TLS=1 (ukrypteret kun lokalt)")
        if self.central_api_url:
            _tjek_central_url(self.central_api_url)
            if not self.central_api_token:
                raise ValueError("CENTRAL_API_URL kræver CENTRAL_API_TOKEN")
        if self.cabinet_control and (not self.central_api_url or not self.mqtt_brugernavn or not self.mqtt_adgangskode):
            raise ValueError("Skabsstyring kræver central API og MQTT-login")
        if self.videresend_interval <= 0:
            raise ValueError("VIDERESEND_INTERVAL skal være større end 0")

    @property
    def base_topic(self) -> str:
        return f"udlaansskab/{self.skab}"

    @property
    def esp32_topic(self) -> str:
        return f"locker/{self.esp32_locker_id}"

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
            central_api_url=os.getenv("CENTRAL_API_URL") or None,
            central_api_token=os.getenv("CENTRAL_API_TOKEN") or None,
            central_api_ca_cert=os.getenv("CENTRAL_API_CA_CERT") or None,
            central_api_schema3=os.getenv("CENTRAL_API_SCHEMA3", "1") != "0",
            videresend_interval=float(os.getenv("VIDERESEND_INTERVAL", "5")),
            esp32_locker_id=os.getenv("ESP32_LOCKER_ID", "01"),
            cabinet_control=os.getenv("CABINET_CONTROL") == "1",
        )


def _tjek_central_url(url: str) -> None:
    """HTTPS kræves. Ukrypteret HTTP kun til en falsk modtager på samme maskine."""
    d = urlsplit(url)
    if d.scheme not in ("https", "http") or not d.hostname:
        raise ValueError("CENTRAL_API_URL skal være en fuld https://-adresse")
    if d.scheme == "http" and d.hostname not in LOKALE_VAERTER:
        raise ValueError("CENTRAL_API_URL kræver https (http kun til localhost)")
    if d.username or d.password or d.query or d.fragment:
        raise ValueError("CENTRAL_API_URL må ikke indeholde login, query eller fragment (brug CENTRAL_API_TOKEN)")
