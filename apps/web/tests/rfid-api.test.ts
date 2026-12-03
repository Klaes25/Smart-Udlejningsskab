import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/rfid/stations/[stationId]/pending/route";
import { POST } from "../app/api/rfid/enrollment-sessions/[sessionId]/scan/route";
import { createRfidRateLimit } from "../lib/rfid-http";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), pollRfidJob: vi.fn(), receiveRfidScan: vi.fn() }));
vi.mock("../db/client", () => ({ getDb: mocks.getDb }));
vi.mock("../lib/rfid-station", () => ({ pollRfidJob: mocks.pollRfidJob, receiveRfidScan: mocks.receiveRfidScan }));

const origin = "http://127.0.0.1:3000";
const token = "A".repeat(43);
const scan = {
  station_id: "enroller-01", session_id: "opaque_Session-01",
  scan_id: "0123456789abcdef0123456789abcdef", uid: "AA:BB:CC:DD",
};
const auth = { Authorization: `Bearer ${token}` };

function get(stationId = scan.station_id, headers: HeadersInit = auth) {
  return GET(new Request(`${origin}/api/rfid/stations/${stationId}/pending`, { headers }),
    { params: Promise.resolve({ stationId }) });
}

function post(body = JSON.stringify(scan), sessionId = scan.session_id, headers: HeadersInit = {}) {
  const request = new Request(`${origin}/api/rfid/enrollment-sessions/${sessionId}/scan`, {
    method: "POST", headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": scan.scan_id, ...headers }, body,
  });
  return POST(request, { params: Promise.resolve({ sessionId }) });
}

async function empty(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.text()).toBe("");
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getDb.mockReturnValue({});
});

describe("RFID station HTTP routes", () => {
  it("afviser manglende token og fremmed station uden en endelig kvittering", async () => {
    const missing = await get(scan.station_id, {});
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");
    await empty(missing, 401);
    await empty(await get(scan.station_id, { Authorization: "Bearer too-short" }), 401);
    expect(mocks.getDb).not.toHaveBeenCalled();
    mocks.pollRfidJob.mockResolvedValue({ status: 401 });
    await empty(await get(), 401);
    mocks.pollRfidJob.mockResolvedValue({ status: 403 });
    await empty(await get(), 403);
    mocks.receiveRfidScan.mockResolvedValue({ status: 403 });
    await empty(await post(), 403);
  });

  it("sender 204 uden krop eller et privat job med firmwarefelterne", async () => {
    mocks.pollRfidJob.mockResolvedValue({ status: 204 });
    await empty(await get(), 204);
    const body = {
      status: "pending", station_id: scan.station_id, session_id: scan.session_id,
      user_label: "Valgt bruger", expires_at: Math.floor(Date.now() / 1000) + 60,
    };
    mocks.pollRfidJob.mockResolvedValue({ status: 200, body });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(body);
    expect(Buffer.byteLength(body.user_label)).toBeLessThanOrEqual(64);
    expect([...body.user_label].every((character) => character.charCodeAt(0) >= 32)).toBe(true);
  });

  it("afviser ugyldige identiteter, UID, nøgle, JSON og størrelse før databaseadgang", async () => {
    await empty(await get("a".repeat(33)), 400);
    await empty(await post(JSON.stringify({ ...scan, scan_id: scan.scan_id.toUpperCase() })), 400);
    await empty(await post(JSON.stringify({ ...scan, uid: "aa:bb:cc:dd" })), 400);
    await empty(await post(JSON.stringify({ ...scan, station_id: "station.name" })), 400);
    await empty(await post(JSON.stringify({ ...scan, captured_at: 1 })), 400);
    await empty(await post("{"), 400);
    await empty(await post(undefined, "another-session"), 400);
    await empty(await post(undefined, "a".repeat(65)), 400);
    await empty(await post(undefined, undefined, { "Idempotency-Key": "wrong" }), 400);
    await empty(await post(undefined, undefined, { "Content-Type": "text/plain" }), 415);
    await empty(await post(" ".repeat(1_025)), 413);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("bevarer den aftalte firmwarekvittering og undlader en body ved scan-ID-konflikt", async () => {
    for (const [status, body] of [
      [200, { ...scan, status: "linked" }],
      [409, { ...scan, status: "rejected", final: true, reason: "session_completed" }],
      [410, { ...scan, status: "rejected", final: true, reason: "session_expired" }],
    ] as const) {
      mocks.receiveRfidScan.mockResolvedValue({ status, body });
      const response = await post();
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual(body);
    }
    expect(mocks.receiveRfidScan).toHaveBeenLastCalledWith({}, token, scan);
    mocks.receiveRfidScan.mockResolvedValue({ status: 409 });
    await empty(await post(), 409);
  });

  it("returnerer 503 uden kvittering ved forbindelses- og transaktionsfejl", async () => {
    mocks.pollRfidJob.mockRejectedValue(new Error("Database unavailable"));
    await empty(await get(), 503);
    mocks.receiveRfidScan.mockRejectedValue(new Error("Commit failed"));
    await empty(await post(), 503);
  });
});

it("begrænser både en enkelt credential og mange skiftende credentials", () => {
  const now = 100_000;
  const limit = createRfidRateLimit();
  for (let count = 0; count < 90; count++) expect(limit(token, now + count * 500)).toBe(0);
  expect(limit(token, now + 59_000)).toBe(1);
  expect(limit("b".repeat(43), now + 59_000)).toBe(0);
  expect(limit(token, now + 60_000)).toBe(0);

  const flood = createRfidRateLimit();
  for (let count = 0; count < 120; count++) expect(flood(null, now)).toBe(0);
  expect(flood(null, now)).toBe(60);
  for (let count = 0; count < 1_200; count++) {
    expect(flood(count.toString(36).padStart(43, "0"), now)).toBe(0);
  }
  expect(flood(token, now)).toBe(60);
  expect(flood(token, now + 60_000)).toBe(0);
});
