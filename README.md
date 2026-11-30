# Smart-Udlejningsskab
Intelligent udlejningsskab med appbaseret adgangskontrol, ESP32, Raspberry Pi, MQTT, lokal database og Azure-integration. Udviklet som tværfagligt eksamensprojekt inden for netværksteknologi og indlejrede systemer.

## Delsystemer

| Mappe | Indhold |
|---|---|
| [`raspberry_pi/`](raspberry_pi/README.md) | Billedgenkendelse ved aflevering (kamera, ML-model, lokal lagring, MQTT) |

## Dashboard på skoleserveren

Den private udviklingsinstans bruger Caddy på `https://127.0.0.1:8443`.
Brug serverens eksisterende SSH-adresse i kommandoerne nedenfor.

```sh
scp kalle@SKAB_SERVER:skab-caddy-root.crt .
ssh -N -L 8443:127.0.0.1:8443 kalle@SKAB_SERVER
```

Importér certifikatet i klientens betroede rodcertifikater, og åbn
`https://127.0.0.1:8443/admin`. Klienten kan også kontrollere forbindelsen
med `curl --cacert skab-caddy-root.crt https://127.0.0.1:8443/login`.
Brug `https://` på port 8443. Den tidligere HTTP-adresse på port 3300
viderestiller til HTTPS, hvis SSH-tunnelen også videresender port 3300
(`-L 3300:127.0.0.1:3300`).

På serveren videresender `/etc/caddy/Caddyfile` til webcontainerens
loopback-port `3301`. HTTPS-adressen skal svare til `BETTER_AUTH_URL`
i `~/.config/skab/pi-dev/compose.env`.

Den versionsstyrede [Caddyfile](infra/caddy/Caddyfile) svarer til
konfigurationen på serveren. Compose-overstyringen til denne instans
publicerer webcontainerens port `3000` på `127.0.0.1:3301`.
