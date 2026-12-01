# ESP32-firmware

| Mappe | Indhold |
|---|---|
| [`SmartLocker_V3/`](SmartLocker_V3/) | Skabets firmware: lås, dørsensor, klimasensor, RFID-læser og MQTT. Mangler endnu README med pinout og flashvejledning |
| [`RFID_Station_V3/`](RFID_Station_V3/README.md) | Station til registrering af nøglebrikker mod backend over HTTPS |

Resten af denne fil beskriver kravene til firmwaren.

Første foreslåede leverance er én måling fra en fysisk sensor til Mosquitto på Raspberry Pi. Notér kortvariant, sensortype, hvad hver måleværdi betyder, og hvad firmwaren rapporterer, når sensoren er utilgængelig. Topics og beskeder står i [MQTT-aftalen](../../docs/MQTT.md), og brokerens login, TLS og ACL i [Pi-opsætningen](../../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls). [Arduino-simulatoren](../../services/arduino-sim/README.md) viser den forventede adfærd. Aftal enheds-ID, topic, beskedformat og klientrettigheder med den ansvarlige for Pi, så målingen kan følges fra skabet til dashboardet. [Raspberry Pi og MQTT](../../services/local-api/README.md) · [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

Ved senere låsestyring skal firmwaren validere afsenderens autoritet, mål og friskhed og afvise gentagne eller retained kommandoer, også efter genstart. Rapportér udfaldet af kommandoen og den målte fysiske tilstand hver for sig. Aftal sikker tilstand, nødadgang og adfærd ved strøm- og netværkstab med gruppen før afprøvning af låsen. [Elektronisk lås](../../docs/SECURITY.md#elektronisk-lås)
