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

Indstillinger: `--host`, `--port`, `--skab` (eller `MQTT_HOST`, `MQTT_PORT`, `SKAB`), `--auto-laas N` (lås igen N sekunder efter, at lågen er lukket), `--afslut` (stop efter scenariet). Ekstern broker kræver `MQTT_TLS=1`, ligesom de andre tjenester.

Interaktive kommandoer: `aaben`, `luk`, `laas`, `oplaas`, `status`, `nedbrud` (stopper uden at melde fra, så brokeren sender Last Will), `quit`.

Scenarier: `udlaan` (lås op → åbn → luk → lås), `glemt-luk` (lås op → åbn), `ulovlig` (forsøg på at åbne låst låge og låse åben låge).

## MQTT

Under `udlaansskab/<skab>/`:

| Topic | Retning | Besked |
| --- | --- | --- |
| `laage/status` | ud, retained | `{"lukket": true}` |
| `laas/status` | ud, retained | `{"laast": true}` |
| `arduino/forbindelse` | ud, retained | `online` / `offline` (Last Will) |
| `laas/kommando` | ind | **Forslag:** `{"kommando": "aabn" \| "laas", "kommando_id": "...", "tidspunkt": "<ISO 8601 med tidszone>"}` |
| `laas/svar` | ud | **Forslag:** `{"kommando_id": "...", "resultat": "udfoert" \| "afvist", "aarsag": "..."}` |

Formatet på `laas/kommando` og `laas/svar` er ikke aftalt endnu og skal bekræftes med den firmwareansvarlige. Det samme gælder `{"laast": ...}`.

Simulationen afviser kommandoer, der er retained, ugyldig JSON, ældre end 30 sekunder, mere end 5 sekunder i fremtiden, eller som har et `kommando_id`, den allerede har set. Den har ingen rigtig autentificering af afsenderen (#22), så den beviser kun formatet og ikke sikkerheden.

## Test

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```
