# Infrastruktur

`postgres/` initialiserer den lokale PostgreSQL-rolle. I udviklingsmiljøet publicerer Compose webappen på loopback, holder databasen privat og kører migrationer via profilen `ops`. [Compose-konfiguration](../compose.yaml) · [Databasevejledning](../docs/DATABASE.md)

Mosquitto hører i den planlagte arkitektur til på Raspberry Pi i enhedsnettet. Forbindelsen mellem Pi og den centrale API samt et eventuelt Azure-deployment afventer gruppens valg af transport, identitet og drift. Terraform er en mulighed for senere infrastrukturarbejde. [Raspberry Pi og MQTT](../services/local-api/README.md)
