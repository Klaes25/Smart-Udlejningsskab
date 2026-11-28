import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IngestCabinet } from "../lib/pi-ingest";

const owner: IngestCabinet = { id: "00000000-0000-4000-8000-000000000001", slug: "testskab" };
const uuid = "6f1c0c1e-2f9b-4c55-9d43-0e5a1b2c3d4e";
const event = { haendelse_uuid: uuid, skab: "testskab", emne: "laage/status", data: { lukket: true }, modtaget_utc: "2026-11-28T11:59:00Z" };
const ingest = vi.hoisted(() => ({ find: vi.fn(), receive: vi.fn() }));
vi.mock("../db/client", () => ({ getDb: () => ({}) }));
vi.mock("../lib/pi-ingest", async (original) => ({
  ...await original<typeof import("../lib/pi-ingest")>(),
  findCabinetByToken: ingest.find,
  receiveObservations: ingest.receive,
}));
const { POST } = await import("../app/api/pi/haendelser/route");

describe("POST /api/pi/haendelser", () => {
  const url = "https://skab.example.test/api/pi/haendelser";
  const token = "t".repeat(43);
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const post = (init: RequestInit) => POST(new Request(url, { method: "POST", ...init }));
  beforeEach(() => {
    ingest.find.mockReset().mockResolvedValue(owner);
    ingest.receive.mockReset().mockResolvedValue({ kind: "ok", receipt: { modtaget: [uuid], afvist: [] } });
  });

  it("returnerer kvitteringen privat", async () => {
    const response = await post({ headers, body: JSON.stringify({ skab: "testskab", haendelser: [event] }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ modtaget: [uuid], afvist: [] });
    expect(ingest.find).toHaveBeenCalledWith(expect.anything(), token);
  });

  it("afviser manglende eller ukendt token før kroppen læses", async () => {
    const missing = await post({ headers: { "content-type": "application/json" }, body: "{}" });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");
    expect(ingest.find).not.toHaveBeenCalled();
    ingest.find.mockResolvedValue(null);
    expect((await post({ headers, body: "{}" })).status).toBe(401);
    expect(ingest.receive).not.toHaveBeenCalled();
  });

  it("afviser forkert indholdstype, for stor krop og ugyldig JSON", async () => {
    expect((await post({ headers: { ...headers, "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
    expect((await post({ headers, body: " ".repeat(384 * 1024 + 1) })).status).toBe(413);
    expect((await post({ headers, body: "{" })).status).toBe(400);
    expect((await post({ headers, body: new Uint8Array([0x7b, 0xff, 0x7d]) })).status).toBe(400);
    expect(ingest.receive).not.toHaveBeenCalled();
  });

  it("oversætter forkert format, forkert skab og databasefejl til statuskoder, Pi'en prøver igen", async () => {
    ingest.receive.mockResolvedValueOnce({ kind: "invalid" });
    expect((await post({ headers, body: "{}" })).status).toBe(400);
    ingest.receive.mockResolvedValueOnce({ kind: "wrong-cabinet" });
    expect((await post({ headers, body: "{}" })).status).toBe(403);
    ingest.find.mockRejectedValueOnce(new Error("forbindelse"));
    const failed = await post({ headers, body: "{}" });
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe("");
  });
});
