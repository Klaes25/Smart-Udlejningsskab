# ESP32-firmware

Denne mappe er reserveret til skabets firmware. Kortvariant, sensorer, pinout og byggeværktøj er åbne valg. Der findes endnu ingen firmware eller flashvejledning i repositoryet.

Første foreslåede leverance er én måling fra en fysisk sensor til Mosquitto på Raspberry Pi. Notér kortvariant, sensortype, hvad hver måleværdi betyder, og hvad firmwaren rapporterer, når sensoren er utilgængelig. Topics og beskeder står i [MQTT-aftalen](../../docs/MQTT.md), og brokerens login, TLS og ACL i [Pi-opsætningen](../../infra/raspberry-pi/README.md#mosquitto-login-acl-og-tls). [Arduino-simulatoren](../../services/arduino-sim/README.md) viser den forventede adfærd. Aftal enheds-ID, topic, beskedformat og klientrettigheder med den ansvarlige for Pi, så målingen kan følges fra skabet til dashboardet. [Raspberry Pi og MQTT](../../services/local-api/README.md) · [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

Ved senere låsestyring skal firmwaren validere afsenderens autoritet, mål og friskhed og afvise gentagne eller retained kommandoer, også efter genstart. Rapportér udfaldet af kommandoen og den målte fysiske tilstand hver for sig. Aftal sikker tilstand, nødadgang og adfærd ved strøm- og netværkstab med gruppen før afprøvning af låsen. [Elektronisk lås](../../docs/SECURITY.md#elektronisk-lås)
