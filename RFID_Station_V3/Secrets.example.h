#pragma once

// Kopiér til Secrets.h i samme mappe. Secrets.h skal IKKE i Git.
// Udfyld med jeres egne værdier; eksemplerne giver aldrig netværksadgang.
namespace Secrets {
constexpr char WIFI_SSID[] = "CHANGE_ME_WIFI";
constexpr char WIFI_PASSWORD[] = "CHANGE_ME_PASSWORD";

// Det er HTTPS-backenden, som I selv deployer i Azure, ikke Azure Portal
// eller en databaseadresse. Baseadressen må ikke slutte med '/'.
constexpr char API_BASE[] = "https://YOUR-API.azurewebsites.net/api";

// Et begrænset token kun til denne stations endpoints. Aldrig admin-token,
// Azure subscription key, databasepassword eller fælles låse-credential.
constexpr char STATION_TOKEN[] = "CHANGE_ME_STATION_TOKEN";

// Indsæt den betroede root CA for jeres faktiske API-certifikatkæde.
// Hele PEM-teksten skal med. En tom CA afvises; der bruges aldrig setInsecure().
constexpr char API_ROOT_CA[] = R"PEM()PEM";

// NTP bruges til certifikaters gyldighed og registreringssessioners udløbstid.
constexpr char NTP_SERVER_1[] = "pool.ntp.org";
constexpr char NTP_SERVER_2[] = "time.cloudflare.com";
}
