#include "StationController.h"
#include "Config.h"
#include <esp_random.h>
#include <time.h>
#include <string.h>

using StationProtocol::Phase;

bool StationController::persist() {
  if (store_.save(scan_)) return true;
  fatalStorageError_ = true;
  jobActive_ = false;
  Serial.println("[LAGER] NVS kunne ikke bekræfte skrivningen. Nye scanninger/HTTP er stoppet; slet ikke NVS.");
  return false;
}

void StationController::begin() {
  retryDelay_ = Config::Station::RETRY_MIN_MS;
  if (!store_.begin(scan_)) {
    fatalStorageError_ = true;
    Serial.println("[LAGER] NVS mangler, er korrupt eller tilhører et andet stations-ID. Afklar gemt scan før ændringer.");
    return;
  }
  if (scan_.phase == Phase::Paused) {
    Serial.printf("[STATION] Gemt scan er pauset: session=%s scan=%s HTTP=%d. Kræver afklaring i backend.\n",
                  scan_.sessionId, scan_.scanId, scan_.httpStatus);
    if (Config::Station::RETRY_PAUSED_SCAN_ON_BOOT) {
      // Denne eksplicitte konfiguration bruges efter rettelse af token/API og backendkontrol.
      // ID'er og UID ændres ikke, og en gammel succes skal stadig kunne kvitteres.
      scan_.phase = Phase::Pending;
      scan_.reason[0] = '\0';
      if (!persist()) return;
      Serial.println("[STATION] Bevidst genforsøg af samme gemte event er aktiveret i Config.h.");
    }
  } else if (scan_.phase == Phase::Pending) {
    Serial.printf("[STATION] Genoptager gemt scan %s. Nye scanninger afventer backendkvittering.\n", scan_.scanId);
  }
  readerReady_ = reader_.begin();
  if (!readerReady_) Serial.println("[RFID] RC522 svarer ikke. Nye scanninger er stoppet; gemt levering kan stadig genoptages.");
  network_.begin();
}

bool StationController::expired() const {
  const time_t current = time(nullptr);
  return current < static_cast<time_t>(Config::Station::MIN_VALID_UNIX_TIME) ||
         static_cast<uint64_t>(current) >= job_.expiresAt ||
         static_cast<uint32_t>(millis() - jobStarted_) >= jobDurationMs_;
}

void StationController::loop() {
  if (fatalStorageError_) return;
  network_.loop();
  if (jobActive_ && expired()) {
    jobActive_ = false;
    Serial.println("[STATION] Registreringsvinduet er udløbet. Administrator skal oprette en ny session.");
  }
  if (!network_.ready()) return;
  // En uafklaret scanning har altid forrang. Ingen næste bruger/brik kan overtage den.
  if (scan_.phase == Phase::Paused) return;
  if (scan_.phase == Phase::Pending) {
    if (firstAttempt_ || static_cast<uint32_t>(millis() - lastAttempt_) >= retryDelay_) {
      firstAttempt_ = false;
      deliverScan();
      lastAttempt_ = millis();
    }
    return;
  }
  if (!readerReady_ || pollingPaused_) return;
  if (jobActive_) {
    pollCard();
    return;
  }
  if (firstAttempt_ || static_cast<uint32_t>(millis() - lastAttempt_) >= Config::Station::JOB_POLL_MS) {
    firstAttempt_ = false;
    pollJob();
    lastAttempt_ = millis();
  }
}

void StationController::pollJob() {
  ApiResponse response;
  api_.pending(response);
  if (response.status == 204) return;
  if (response.status != 200 || !response.bodyComplete) {
    Serial.printf("[API] Kunne ikke hente et nyt job (HTTP %d). Ingen brik er tilknyttet.\n", response.status);
    if ((response.status >= 300 && response.status < 400) ||
        (response.status >= 400 && response.status < 500 && response.status != 408 && response.status != 429)) {
      pollingPaused_ = true;
      Serial.println("[API] Jobpolling er pauset. Ret token/rettigheder/API og genstart; eksisterende NVS slettes ikke.");
    }
    return;
  }
  StationProtocol::Job candidate;
  const uint64_t now = static_cast<uint64_t>(time(nullptr));
  if (!StationProtocol::parseJob(response.body, response.length, Config::Station::ID,
                                 now, Config::Station::MAX_JOB_SECONDS, candidate)) {
    Serial.println("[API] Job afvist: format, station eller udløbstid er ugyldig. Maksimum er 60 sekunder.");
    return;
  }
  if (strcmp(candidate.sessionId, lastJob_) == 0 ||
      (scan_.phase != Phase::Empty && strcmp(candidate.sessionId, scan_.sessionId) == 0)) return;
  job_ = candidate;
  strcpy(lastJob_, job_.sessionId);
  jobStarted_ = millis();
  jobDurationMs_ = static_cast<uint32_t>((job_.expiresAt - now) * 1000ULL);
  emptySamples_ = 0;
  fieldWasClear_ = false;
  jobActive_ = true;
  Serial.printf("[STATION] Registrering for %s. Fjern alle brikker fra læseren.\n", job_.userLabel);
}

void StationController::pollCard() {
  if (expired()) return;
  if (static_cast<uint32_t>(millis() - lastRfidPoll_) < Config::Station::RFID_POLL_MS) return;
  lastRfidPoll_ = millis();
  String uid;
  const RfidReader::Result result = reader_.readPresence(uid);
  if (expired()) return;  // Et læseforsøg må ikke overskride sessionens frist.
  if (!fieldWasClear_) {
    emptySamples_ = result == RfidReader::Result::Absent ? emptySamples_ + 1 : 0;
    if (emptySamples_ >= Config::Station::CLEAR_SAMPLES) {
      fieldWasClear_ = true;
      Serial.println("[STATION] Klar: vis én nøglebrik. Backend kontrollerer stadig bruger og adgang.");
    }
    return;
  }
  if (result != RfidReader::Result::UidRead || !StationProtocol::validUid(uid.c_str())) return;
  const uint64_t capturedAt = static_cast<uint64_t>(time(nullptr));
  if (capturedAt >= job_.expiresAt || job_.expiresAt - capturedAt > Config::Station::MAX_JOB_SECONDS) {
    jobActive_ = false;
    Serial.println("[STATION] Uret/sessionen ændrede sig under scanningen. Opret en ny session.");
    return;
  }
  scan_ = StationProtocol::Scan{};
  scan_.phase = Phase::Pending;
  strcpy(scan_.stationId, Config::Station::ID);
  strcpy(scan_.sessionId, job_.sessionId);
  strcpy(scan_.uid, uid.c_str());
  scan_.capturedAt = capturedAt;
  scan_.expiresAt = job_.expiresAt;
  uint8_t randomBytes[16];
  esp_fill_random(randomBytes, sizeof(randomBytes));  // WiFi er aktivt under denne operation.
  constexpr char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < sizeof(randomBytes); ++i) {
    scan_.scanId[2 * i] = hex[randomBytes[i] >> 4];
    scan_.scanId[2 * i + 1] = hex[randomBytes[i] & 0x0F];
  }
  scan_.scanId[32] = '\0';
  jobActive_ = false;
  if (!persist()) return;  // Vigtig rækkefølge: varig lokal gemning FØR første HTTP-forsøg.
  retryDelay_ = Config::Station::RETRY_MIN_MS;
  firstAttempt_ = true;
  Serial.printf("[STATION] Scan %s gemt lokalt; afventer backend. Det er endnu ikke en tilknytning.\n", scan_.scanId);
}

void StationController::pauseScan(int httpStatus, const char* reason) {
  scan_.phase = Phase::Paused;
  scan_.httpStatus = httpStatus;
  strncpy(scan_.reason, reason, sizeof(scan_.reason) - 1);
  scan_.reason[sizeof(scan_.reason) - 1] = '\0';
  if (!persist()) return;
  Serial.printf("[STATION] Levering PAUSET, HTTP %d. Session=%s scan=%s. Afklar i backend; nye brikker er blokeret.\n",
                httpStatus, scan_.sessionId, scan_.scanId);
}

void StationController::finishScan(Phase result, int httpStatus) {
  scan_.phase = result;
  scan_.httpStatus = httpStatus;
  strcpy(scan_.reason, result == Phase::Linked ? "backend_linked" : "backend_rejected");
  // Behold den afsluttede records identitet. Et gentaget gammelt job genarmerer ikke.
  if (!persist()) return;
  if (result == Phase::Linked) Serial.println("[STATION] Backend har BEKRÆFTET tilknytningen. Klar til en ny session.");
  else Serial.println("[STATION] Backend har AFVIST denne registrering endeligt. Ingen tilknytning blev godkendt.");
  retryDelay_ = Config::Station::RETRY_MIN_MS;
}

void StationController::deliverScan() {
  ApiResponse response;
  api_.submit(scan_, response);
  const auto receipt = response.bodyComplete
      ? StationProtocol::parseReceipt(response.body, response.length, scan_)
      : StationProtocol::Receipt::Invalid;
  if ((response.status == 200 || response.status == 201) && receipt == StationProtocol::Receipt::Linked) {
    finishScan(Phase::Linked, response.status);
    return;
  }
  if ((response.status == 409 || response.status == 410) && receipt == StationProtocol::Receipt::Rejected) {
    finishScan(Phase::Rejected, response.status);
    return;
  }
  if (response.status == 0 || (response.status >= 300 && response.status < 400) ||
      (response.status >= 400 && response.status < 500 && response.status != 408 && response.status != 429)) {
    pauseScan(response.status, "api_requires_attention");
    return;
  }
  // Timeout, 5xx, 408/429 eller en forkert/ufuldstændig succes-kvittering er uafklaret.
  // Vi ændrer aldrig scan_id, UID eller session. Også efter reboot bruges samme event.
  Serial.printf("[STATION] Ingen sikker kvittering (HTTP %d). Samme event bevares og genforsøges.\n", response.status);
  retryDelay_ = retryDelay_ < Config::Station::RETRY_MAX_MS / 2
      ? retryDelay_ * 2 : Config::Station::RETRY_MAX_MS;
}
