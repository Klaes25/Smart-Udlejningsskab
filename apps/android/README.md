# Android-app (TWA)

Android-appen er en Trusted Web Activity: en APK, der åbner webappen i Chrome uden adresselinje. Al logik, login og adgangskontrol ligger i webappen og den centrale backend. Appen indeholder ingen data, credentials eller forbindelse til MQTT, Raspberry Pi eller ESP32.

Kun [`twa-manifest.json`](twa-manifest.json) versionsstyres. [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) genererer Android-projektet ud fra den. Det genererede projekt, signeringsnøglen og byggede APK'er holdes ude af Git.

## Status

Appen peger på `https://skab-dash.swedencentral.cloudapp.azure.com:8443/`. En signeret APK (version 1.0.0, Android 7.0 eller nyere) er bygget 1. december 2026 med Bubblewrap 1.28.0, og signaturen er verificeret med `apksigner`. Den er endnu ikke installeret på en telefon.

Webmanifest og ikoner var ikke deployet på serveren ved første build. Ikonerne blev derfor hentet fra en lokal kopi af `apps/web/public`, og `webManifestUrl` blev udeladt i byggekopien. Ikonfilerne er de samme.

Signeringscertifikatets SHA-256-fingeraftryk er `F9:08:9C:F2:CF:13:E9:B6:47:87:B6:51:9B:12:A9:E5:BE:ED:DA:CD:89:7F:B9:D8:40:FB:68:BE:20:A2:82:6E`.

Adressen bruger port 8443. Det er ikke afprøvet, om Chrome godkender bindingen til domænet på en anden port end 443. Hvis ikke, viser appen en adresselinje øverst, men virker ellers.

## Forudsætninger

- Webappen kører på en offentlig HTTPS-adresse med et gyldigt certifikat. Telefonen skal kunne nå adressen, og Android godtager ikke et selvsigneret certifikat. Den private Caddy-instans bag SSH-tunnel er ikke nok.
- Node.js 22. Bubblewrap tilbyder selv at hente JDK 17 og Android SDK første gang.

## Byg APK'en

Kør fra denne mappe. Ret `host` og URL'erne i `twa-manifest.json`, hvis domænet ændres.

```bash
npx @bubblewrap/cli@1.28.0 doctor
npx @bubblewrap/cli@1.28.0 update --skipVersionUpgrade
npx @bubblewrap/cli@1.28.0 build
```

`update` henter ikonerne fra webappen og genererer projektet. `build` opretter signeringsnøglen `android.keystore`, hvis den mangler, og spørger efter adgangskoder. Resultatet er `app-release-signed.apk`.

Opbevar `android.keystore` og adgangskoderne sikkert uden for Git, fx i gruppens adgangskodeadministrator. Uden nøglen kan appen ikke opdateres på telefoner, der allerede har den installeret.

## Bind appen til domænet

Chrome viser kun appen uden adresselinje, når domænet bekræfter appens signeringscertifikat via `/.well-known/assetlinks.json`. Ellers vises en adresselinje øverst, men appen virker stadig.

1. Vis fingeraftrykket (linjen `SHA256:`): `keytool -list -v -keystore android.keystore -alias udlejningsskab`. `keytool` følger med den JDK, Bubblewrap har hentet.
2. Sæt i serverens `.env`:
   ```bash
   ANDROID_PACKAGE_NAME=dk.udlejningsskab.twa
   ANDROID_CERT_SHA256=F9:08:9C:F2:CF:13:E9:B6:47:87:B6:51:9B:12:A9:E5:BE:ED:DA:CD:89:7F:B9:D8:40:FB:68:BE:20:A2:82:6E
   ```
3. Genstart webcontaineren og kontrollér: `curl https://skab-dash.swedencentral.cloudapp.azure.com:8443/.well-known/assetlinks.json`

Ruten svarer 404, så længe værdierne mangler eller er ugyldige. Værdierne er offentlige og ikke secrets.

## Installér på telefonen

Med USB-fejlsøgning slået til: `adb install app-release-signed.apk`. Alternativt kan APK-filen kopieres til telefonen og åbnes. Det kræver, at installation fra ukendte kilder tillades for den app, der åbner filen.

## Opdatering

Webappens ændringer slår igennem i appen med det samme, uden ny APK. Byg kun en ny APK ved ændringer i `twa-manifest.json`, fx navn, farver, ikon eller domæne. Kør så `update` uden `--skipVersionUpgrade`, så versionsnummeret tælles op.
