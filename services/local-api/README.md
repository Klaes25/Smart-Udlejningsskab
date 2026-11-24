# Raspberry Pi og MQTT

Denne mappe er reserveret til Pi-tjenesten. FastAPI, SQLite og Mosquitto er planlagt. Der findes endnu ingen tjeneste, brokerkonfiguration eller startkommando til Pi i repositoryet.

| Forbindelse | Pi-tjenestens ansvar | Aftales med |
| --- | --- | --- |
| ESP32 → Mosquitto → Pi-tjeneste | Knyt MQTT-klientens identitet til det tilladte skab og topic. Validér observationen, og bevar hændelses-ID og oprindelig måletid. | Den firmwareansvarlige. Aftal topic, beskedformat, QoS, retained-politik og hvordan en sensorfejl angives. |
| Pi-tjeneste → central API | Videresend gyldige observationer. Brug lokal SQLite til den aftalte håndtering af udfald og gensendelse. | Den webansvarlige. Aftal transport, autentificering, kvittering, dublethåndtering og hvilke data der vedligeholdes centralt. |

Første leverance kan afprøves med en syntetisk observation på et isoleret testnet. Følg samme hændelses-ID ved modtagelse og videresendelse. Afbryd forbindelsen til central API og kontrollér, at en observation, der gensendes efter genforbindelse, beholder ID og måletid. Gentag derefter med ESP32 og den valgte sensor. [Fælles prøve](../../docs/PROJECT_CONTEXT.md#første-fælles-prøve)

En senere kommandovej til låsen kræver en autoriseret anmodning fra central API. Kø og gensendelse af telemetri må aldrig genafspille en oplåsningskommando. [Sikkerhedsgrundlag](../../docs/SECURITY.md) · [Trusselsmodel](../../docs/THREAT_MODEL.md)
