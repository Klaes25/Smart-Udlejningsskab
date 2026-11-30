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
