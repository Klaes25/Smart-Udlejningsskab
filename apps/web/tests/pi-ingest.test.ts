import { describe, expect, it } from "vitest";
import { bearerToken, checkEvent, hashToken, receiveObservations, type IngestCabinet } from "../lib/pi-ingest";

const owner: IngestCabinet = { id: "00000000-0000-4000-8000-000000000001", slug: "testskab" };
const now = new Date("2026-11-28T12:00:00Z");
const uuid = "6f1c0c1e-2f9b-4c55-9d43-0e5a1b2c3d4e";
const event = (patch: Record<string, unknown> = {}) => ({
  haendelse_uuid: uuid, skab: "testskab", emne: "laage/status", data: { lukket: true },
  modtaget_utc: "2026-11-28T11:59:00.123456+00:00", ...patch,
});

describe("bearerToken", () => {
  it("accepterer kun et Bearer-token i det udstedte format", () => {
    const token = "a".repeat(43);
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    for (const header of [null, "", token, `bearer ${token}`, `Bearer ${token} x`, "Bearer kort", `Basic ${token}`, `Bearer ${"a".repeat(129)}`]) {
      expect(bearerToken(header)).toBeNull();
    }
  });

  it("hasher tokenet som SHA-256 hex", () => {
    expect(hashToken("test")).toBe("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08");
  });
});

describe("checkEvent", () => {
  it("godkender de aftalte emner i Pi-tjenestens format", () => {
    for (const patch of [
      {}, { emne: "laas/status", data: { laast: false } },
      { emne: "arduino/forbindelse", data: { status: "offline" } }, { emne: "pi/forbindelse", data: { status: "online" } },
      { emne: "kamera/resultat", data: { anmodning_id: "a1", status: "GODKENDT", event_id: "e-1", sikkerhed: 0.97, genkendt_type: "usb_stik", udlaan_id: 42 } },
      { emne: "kamera/resultat", data: { anmodning_id: "a1", status: "FEJL", event_id: null, forklaring: "Ingen genstand" } },
      { modtaget_utc: "2026-11-28T12:04:00Z" },
    ]) {
      const checked = checkEvent(event(patch), owner, now);
      expect(checked, JSON.stringify(patch)).toMatchObject({ ok: true, value: { id: uuid, cabinetId: owner.id } });
    }
  });

  it("afviser med årsag og gentager det sendte id", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ skab: "skab2" }, "Forkert skab"],
      [{ emne: "laas/kommando", data: { kommando: "aabn" } }, "Ugyldigt format"],
      [{ emne: "laage/status", data: { lukket: "ja" } }, "Ugyldige data for emnet"],
      [{ emne: "laage/status", data: { lukket: true, ekstra: 1 } }, "Ugyldige data for emnet"],
      [{ emne: "kamera/resultat", data: { anmodning_id: "a 1", status: "GODKENDT" } }, "Ugyldige data for emnet"],
      [{ emne: "kamera/resultat", data: { anmodning_id: "a1", status: "GODKENDT", sikkerhed: true } }, "Ugyldige data for emnet"],
      [{ emne: "kamera/resultat", data: { anmodning_id: "a1", status: "OK" } }, "Ugyldige data for emnet"],
      [{ emne: "kamera/resultat", data: { anmodning_id: "a1", status: "FEJL", forklaring: "x".repeat(4100) } }, "Data er for store"],
      [{ modtaget_utc: "2026-11-28T12:06:00Z" }, "Tidspunktet ligger i fremtiden"],
      [{ modtaget_utc: "2026-11-28 11:59:00" }, "Ugyldigt format"],
      [{ data: [true] }, "Ugyldigt format"],
    ];
    for (const [patch, reason] of cases) {
      expect(checkEvent(event(patch), owner, now), JSON.stringify(patch).slice(0, 80)).toEqual({ ok: false, id: uuid, reason });
    }
  });

  it("afviser id'er uden det aftalte format og gentager kun læsbare id'er", () => {
    expect(checkEvent(event({ haendelse_uuid: uuid.toUpperCase() }), owner, now)).toEqual({ ok: false, id: uuid.toUpperCase(), reason: "Ugyldigt format" });
    expect(checkEvent(event({ haendelse_uuid: 7 }), owner, now)).toMatchObject({ ok: false, id: null });
    expect(checkEvent(event({ haendelse_uuid: "x".repeat(65) }), owner, now)).toMatchObject({ ok: false, id: null });
    expect(checkEvent(null, owner, now)).toMatchObject({ ok: false, id: null });
  });
});

describe("receiveObservations uden database", () => {
  const db = new Proxy({}, { get: () => { throw new Error("databasen må ikke kaldes"); } }) as never;

  it("afviser hele portionen ved forkert ydre format", async () => {
    for (const body of [null, [], {}, { skab: "testskab" }, { skab: "testskab", haendelser: [] },
      { skab: "Test", haendelser: [event()] }, { skab: "testskab", haendelser: Array(51).fill(event()) }]) {
      expect(await receiveObservations(db, owner, body, now)).toEqual({ kind: "invalid" });
    }
  });

  it("afviser en portion fra et andet skab end tokenets", async () => {
    expect(await receiveObservations(db, owner, { skab: "skab1", haendelser: [event()] }, now)).toEqual({ kind: "wrong-cabinet" });
  });

  it("kvitterer for ugyldige hændelser uden at skrive", async () => {
    const result = await receiveObservations(db, owner, { skab: "testskab", haendelser: [event({ skab: "skab2" }), { emne: "x" }] }, now);
    expect(result).toEqual({ kind: "ok", receipt: { modtaget: [], afvist: [{ haendelse_uuid: uuid, aarsag: "Forkert skab" }] } });
  });
});

it("validerer DHT22, måletid, skabsbinding og heartbeat uafhængigt", () => {
  const values = { schema: 3, locker_id: "01", boot_id: "a".repeat(32), temp_c: -40, humidity_pct: 100,
    sample_unix_s: Date.parse("2026-11-28T11:59:00Z") / 1000, sample_uptime_ms: 123 };
  const sample = (data: object) => event({ emne: "climate", data });
  expect(checkEvent(sample(values), owner, now)).toMatchObject({ ok: true });
  for (const patch of [
    { temp_c: -40.1 }, { temp_c: 80.1 }, { temp_c: NaN }, { temp_c: Infinity }, { temp_c: "22.4" },
    { humidity_pct: -0.1 }, { humidity_pct: 100.1 }, { humidity_pct: false }, { extra: 1 },
    { locker_id: "02" }, { sample_uptime_ms: -1 }, { sample_unix_s: values.sample_unix_s - 61 },
  ]) expect(checkEvent(sample({ ...values, ...patch }), owner, now), JSON.stringify(patch)).toMatchObject({ ok: false });
  expect(checkEvent(sample({ ...values, locker_id: "02" }), { ...owner, esp32LockerId: "02" }, now)).toMatchObject({ ok: true });
  const heartbeat = event({ emne: "pi/heartbeat", data: {}, modtaget_utc: now.toISOString() });
  expect(checkEvent(heartbeat, owner, now)).toMatchObject({ ok: true });
  expect(checkEvent(heartbeat, owner, new Date(+now + 60_001))).toMatchObject({ ok: false, reason: "Heartbeat er udløbet" });
  expect(checkEvent({ ...heartbeat, data: { online: true } }, owner, now)).toMatchObject({ ok: false });
});
