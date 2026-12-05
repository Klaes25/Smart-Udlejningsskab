# Arduino-simulation

Opfører sig som skabets Arduino/ESP32 på MQTT, så Pi-tjenesterne kan testes uden hardware.

## Start

```bash
cd services/arduino-sim
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m arduino_sim                      # interaktiv
.venv/bin/python -m arduino_sim --scenario udlaan    # fast forløb, derefter interaktiv
```

Indstillinger: `--host`, `--port`, `--esp32-id` (eller `MQTT_HOST`, `MQTT_PORT`, `ESP32_LOCKER_ID`), `--auto-laas N` (lås igen N sekunder efter, at lågen er lukket), `--afslut` (stop efter scenariet). Ekstern broker kræver `MQTT_TLS=1`, ligesom de andre tjenester.

Interaktive kommandoer: `aaben`, `luk`, `laas`, `oplaas`, `status`, `nedbrud` (stopper uden at melde fra, så brokeren sender Last Will), `quit`.

Scenarier: `udlaan` (lås op → åbn → luk → lås), `glemt-luk` (lås op → åbn), `ulovlig` (forsøg på at åbne låst låge og låse åben låge).

## MQTT

Simulatoren sender `locker/<id>/status` og `locker/<id>/state` med schema 3 og `simulated: true`. Standard-ID er `01`. Begge topics sendes retained. En live `state` sendes også hvert femte sekund. Læs formaterne i [MQTT-aftalen](../../docs/MQTT.md).

## Test

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```
