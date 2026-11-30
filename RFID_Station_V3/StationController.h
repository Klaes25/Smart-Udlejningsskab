#pragma once
#include "RfidReader.h"
#include "ScanStore.h"
#include "StationApi.h"
#include "StationNetwork.h"

class StationController {
public:
  void begin();
  void loop();
private:
  RfidReader reader_;
  ScanStore store_;
  StationApi api_;
  StationNetwork network_;
  StationProtocol::Scan scan_;
  StationProtocol::Job job_;
  bool fatalStorageError_ = false;
  bool readerReady_ = false;
  bool pollingPaused_ = false;
  bool jobActive_ = false;
  bool fieldWasClear_ = false;
  bool firstAttempt_ = true;
  uint8_t emptySamples_ = 0;
  uint32_t lastRfidPoll_ = 0;
  uint32_t jobStarted_ = 0;
  uint32_t jobDurationMs_ = 0;
  uint32_t lastAttempt_ = 0;
  uint32_t retryDelay_ = 0;
  char lastJob_[65]{};

  bool expired() const;
  bool persist();
  void pollJob();
  void pollCard();
  void deliverScan();
  void pauseScan(int httpStatus, const char* reason);
  void finishScan(StationProtocol::Phase result, int httpStatus);
};
