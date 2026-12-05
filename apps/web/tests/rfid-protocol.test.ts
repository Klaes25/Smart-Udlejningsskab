import { describe, expect, it } from "vitest";
import { stationScanInput } from "../lib/rfid-protocol";

describe("registreringsstationens UID-format", () => {
  const scan = { station_id: "enroller-01", session_id: "8176fecb-1a68-4f41-b23e-93091614d113", scan_id: "0".repeat(32) };

  it.each(["01:0A:BC:00", "01:0A:BC:00:11:22:33", "01:0A:BC:00:11:22:33:44:55:66"])("accepterer firmwareformatet %s", (uid) => {
    expect(stationScanInput.safeParse({ ...scan, uid }).success).toBe(true);
  });

  it.each(["010ABC00", "01:0a:BC:00", "01:0A:BC", "01:0A:BC:00:11", "01:0A:BC:GG"])("afviser %s", (uid) => {
    expect(stationScanInput.safeParse({ ...scan, uid }).success).toBe(false);
  });
});

it("matcher firmwaregrænser for stations-, sessions- og scan-ID", () => {
  const scan = { station_id: "s".repeat(32), session_id: "_".repeat(64), scan_id: "a0".repeat(16), uid: "AA:BB:CC:DD" };
  expect(stationScanInput.safeParse(scan).success).toBe(true);
  for (const invalid of [
    { station_id: "s".repeat(33) }, { station_id: "æ" }, { session_id: "" }, { session_id: "_".repeat(65) },
    { session_id: "id\0" }, { scan_id: "a".repeat(31) }, { scan_id: "A".repeat(32) }, { uid: "AA:BB:CC:DD\n" },
    { captured_at: 1796212860 }, { expires_at: 1796212860 },
  ]) {
    expect(stationScanInput.safeParse({ ...scan, ...invalid }).success).toBe(false);
  }
});
