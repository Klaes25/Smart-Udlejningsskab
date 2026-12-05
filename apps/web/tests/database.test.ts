import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectDatabase } from "../db/client";
import { account, cabinet, cabinetObservation, equipment, event, loan, rfidJob, rfidReceipt, rfidStation, rfidTag, session, user } from "../db/schema";
import { createAuth } from "../lib/auth";
import { changeClimateLimits } from "../lib/cabinet-climate";
import { cabinetClimateHistory, monitorCabinets, pruneMonitoring } from "../lib/cabinet-monitoring";
import { describeCabinetState } from "../lib/cabinet-state";
import { changeEquipment, dashboardMetrics, findEquipment, latestCabinetReadings, listCabinets, listEquipment, listEvents, listLoans, listUsers, readData } from "../lib/data";
import { findCabinetByToken, receiveObservations } from "../lib/pi-ingest";
import { cancelRfidJob, findRfidStation, pollRfidJob, receiveRfidScan, rfidDashboard, setRfidTagState, startRfidJob, testRfidTag } from "../lib/rfid-station";
import { changeUser } from "../lib/users";
import { createFirstAdmin, issueCabinetToken, issueStationToken, revokeCabinetToken, revokeStationToken } from "../scripts/ops";

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const input = { name: "Integrationstest", description: "", category: "Testudstyr", serialNumber: "TEST-01", status: "available" };

it("giver en neutral fejl ved utilgængelig PostgreSQL", async () => {
  vi.stubEnv("DATABASE_URL", "postgres://test@127.0.0.1:1/skab");
  try {
    await expect(readData(dashboardMetrics)).rejects.toThrow("Databasen kunne ikke tilgås");
  } finally {
    vi.unstubAllEnvs();
  }
});

describe.skipIf(!ownerUrl || !appUrl)("isoleret PostgreSQL 17 med migreret tom database", () => {
  const owner = ownerUrl ? connectDatabase(ownerUrl) : null;
  const runtime = appUrl ? connectDatabase(appUrl) : null;
  const email = "integration@example.test";
  const password = process.env.TEST_ADMIN_PASSWORD ?? randomBytes(24).toString("base64url");
  let actor: { id: string; role: string };
  let borrowerId: string;
  let equipmentId: string;

  beforeAll(async () => {
    const [state] = await owner!.db.select({ id: user.id }).from(user).limit(1);
    if (state || (await dashboardMetrics(runtime!.db)).registered !== 0 || (await listEvents(runtime!.db)).length) {
      throw new Error("Integrationsprøver kræver en isoleret, tom database");
    }
  });

  afterAll(async () => {
    await Promise.all([owner?.close(), runtime?.close()]);
  });

  it("læser en tom installation og nøgletal beregnet i databasen", async () => {
    expect(await dashboardMetrics(runtime!.db)).toEqual({ registered: 0, available: 0, activeLoans: 0 });
    expect(await listEquipment(runtime!.db)).toEqual([]);
    expect(await listLoans(runtime!.db)).toEqual([]);
    expect(await listUsers(runtime!.db)).toEqual([]);
  });

  it("opretter første administrator og verificerer Better Auth-session", async () => {
    await createFirstAdmin(owner!.db, { email, password, name: "Integrationskonto" });
    await expect(createFirstAdmin(owner!.db, { email, password, name: "Integrationskonto" })).rejects.toThrow("allerede");
    const url = "http://127.0.0.1:3000";
    const auth = createAuth(runtime!.db, { baseURL: url, secret: randomBytes(32).toString("hex") });
    const response = await auth.handler(new Request(url + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }));
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="));
    expect(/HttpOnly/i.test(cookie ?? "")).toBe(true);
    expect(/SameSite=Lax/i.test(cookie ?? "")).toBe(true);
    const valid = await auth.api.getSession({ headers: new Headers({ cookie: cookie?.split(";")[0] ?? "" }) });
    expect(valid?.user.role).toBe("admin");
    actor = { id: valid!.user.id, role: valid!.user.role };
    const [record] = await owner!.db.insert(user).values({ name: "Testlåner", email: "borrower@example.test" }).returning();
    borrowerId = record.id;
  });

  it("afviser anonyme mutationer og skrivning fra en låner", async () => {
    const change = { kind: "create", input } as const;
    await expect(changeEquipment(runtime!.db, null, change)).rejects.toThrow("Administratoradgang");
    await expect(changeEquipment(runtime!.db, { id: borrowerId, role: "borrower" }, change)).rejects.toThrow("Administratoradgang");
    expect(await listEquipment(runtime!.db)).toEqual([]);
    await expect(runtime!.db.update(user).set({ role: "admin" }).where(eq(user.id, borrowerId))).rejects.toThrow();
  });

  it("opretter, søger og redigerer udstyr med atomisk auditlog", async () => {
    equipmentId = await changeEquipment(runtime!.db, actor, { kind: "create", input });
    await expect(changeEquipment(runtime!.db, actor, { kind: "create", input })).rejects.toThrow();
    // Identiteten kontrolleres igen under transaktionen.
    await expect(changeEquipment(runtime!.db, { id: randomUUID(), role: "admin" }, {
      kind: "create", input: { ...input, serialNumber: "ROLLBACK" },
    })).rejects.toThrow();
    expect(await dashboardMetrics(runtime!.db)).toEqual({ registered: 1, available: 1, activeLoans: 0 });
    expect(await listEquipment(runtime!.db, { q: "test-01", status: "available" })).toHaveLength(1);
    expect(await listEvents(runtime!.db)).toHaveLength(1);
    await changeEquipment(runtime!.db, actor, { kind: "update", id: equipmentId, input: { ...input, status: "maintenance" } });
    expect((await findEquipment(runtime!.db, equipmentId))?.status).toBe("maintenance");
    expect(await dashboardMetrics(runtime!.db)).toEqual({ registered: 1, available: 0, activeLoans: 0 });
  });

  it("håndhæver relationer, datoer og højst ét aktivt udlån og bevarer historik ved arkivering", async () => {
    const record = { equipmentId, userId: borrowerId, startsAt: new Date("2026-11-19"), dueAt: new Date("2026-12-01") };
    await expect(owner!.db.insert(loan).values({ ...record, equipmentId: randomUUID() })).rejects.toThrow();
    await expect(owner!.db.insert(loan).values({ ...record, dueAt: record.startsAt })).rejects.toThrow();
    await expect(owner!.db.insert(loan).values({ ...record, status: "returned" })).rejects.toThrow();
    await changeEquipment(runtime!.db, actor, { kind: "update", id: equipmentId, input });
    await owner!.db.insert(loan).values(record);
    await expect(owner!.db.insert(loan).values(record)).rejects.toThrow();
    expect(await dashboardMetrics(runtime!.db)).toEqual({ registered: 1, available: 0, activeLoans: 1 });
    expect(await listLoans(runtime!.db, actor.id)).toEqual([]);
    expect(await listLoans(runtime!.db, borrowerId)).toHaveLength(1);
    await expect(changeEquipment(runtime!.db, actor, { kind: "archive", id: equipmentId })).rejects.toThrow("aktivt udlån");
    await owner!.db.update(loan).set({ status: "returned", returnedAt: record.dueAt }).where(eq(loan.equipmentId, equipmentId));
    await changeEquipment(runtime!.db, actor, { kind: "archive", id: equipmentId });
    expect(await dashboardMetrics(runtime!.db)).toEqual({ registered: 0, available: 0, activeLoans: 0 });
    expect(await listEquipment(runtime!.db, { status: "archived" })).toHaveLength(1);
    expect(await listLoans(runtime!.db)).toHaveLength(1);
    expect((await listEvents(runtime!.db))[0].type).toBe("equipment_archived");
    await expect(runtime!.db.delete(event)).rejects.toThrow();
    expect(await owner!.db.select().from(equipment)).toHaveLength(1);
  });
  const borrower = {
    name: "  Sprint Låner  ", email: " Sprint@example.test ",
    password: randomBytes(24).toString("base64url"),
  };
  let managedUser: string;

  it("kræver administrator, afviser ugyldigt input og beskytter den sidste aktive administrator", async () => {
    const create = { kind: "create", input: borrower } as const;
    await expect(changeUser(runtime!.db, null, create)).rejects.toThrow("Administratoradgang");
    await expect(changeUser(runtime!.db, { id: borrowerId, role: "borrower" }, create)).rejects.toThrow("Administratoradgang");
    await expect(changeUser(runtime!.db, { id: borrowerId, role: "admin" }, create)).rejects.toThrow("Administratoradgang");
    await expect(changeUser(runtime!.db, actor, { ...create, input: { ...borrower, role: "admin" } })).rejects.toThrow();
    await expect(changeUser(runtime!.db, actor, { ...create, input: { ...borrower, email: "ugyldig" } })).rejects.toThrow();
    await expect(changeUser(runtime!.db, actor, { kind: "deactivate", id: actor.id })).rejects.toThrow("sidste aktive");
    await expect(runtime!.db.execute(sql`
      insert into auth_accounts (user_id, account_id, provider_id, password)
      values (${actor.id}, ${randomUUID()}, 'credential', 'test')
    `)).rejects.toThrow();
    expect(await listUsers(runtime!.db, "sprint")).toEqual([]);
  });

  it("opretter en aktiv låner, hasher adgangskoden og afviser dubletter ved oprettelse og redigering", async () => {
    const create = { kind: "create", input: borrower } as const;
    managedUser = await changeUser(runtime!.db, actor, create);
    expect(await listUsers(runtime!.db, "SPRINT@")).toMatchObject([{
      id: managedUser, name: "Sprint Låner", email: "sprint@example.test", role: "borrower", active: true,
    }]);
    const [credential] = await owner!.db.select().from(account).where(eq(account.userId, managedUser));
    expect(credential.password).toBeTruthy();
    expect(credential.password === borrower.password).toBe(false);
    await expect(changeUser(runtime!.db, actor, create)).rejects.toThrow("allerede");
    await expect(changeUser(runtime!.db, actor, {
      kind: "update", id: managedUser, input: { name: "Overlap", email },
    })).rejects.toThrow("allerede");
    await changeUser(runtime!.db, actor, {
      kind: "update", id: managedUser, input: { name: "Redigeret Låner", email: " NY@example.test " },
    });
    expect(await listUsers(runtime!.db, "redigeret")).toMatchObject([{
      id: managedUser, name: "Redigeret Låner", email: "ny@example.test", role: "borrower",
    }]);
  });

  it("afviser login og eksisterende session ved deaktivering og tillader nyt login efter aktivering", async () => {
    const url = "https://skab.example.test";
    const auth = createAuth(runtime!.db, { baseURL: url, secret: randomBytes(32).toString("hex") });
    const login = (previousCookie?: string) => auth.handler(new Request(url + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json", ...(previousCookie ? { cookie: previousCookie } : {}) },
      body: JSON.stringify({ email: "ny@example.test", password: borrower.password }),
    }));
    const first = await login();
    expect(first.status).toBe(200);
    const cookie = first.headers.getSetCookie().find((value) => value.includes("session_token="));
    const headers = new Headers({ cookie: cookie?.split(";")[0] ?? "" });
    expect(/; Secure/i.test(cookie ?? "")).toBe(true);
    expect((await auth.api.getSession({ headers }))?.user.active).toBe(true);
    const renewed = await login(headers.get("cookie") ?? undefined);
    expect(renewed.status).toBe(200);
    const newCookie = renewed.headers.getSetCookie().find(value => value.includes("session_token="));
    expect(Boolean(newCookie && newCookie.split(";")[0] !== headers.get("cookie"))).toBe(true);
    await changeUser(runtime!.db, actor, { kind: "deactivate", id: managedUser });
    expect(await auth.api.getSession({ headers })).toBeNull();
    expect((await login()).status).toBe(401);
    expect(await owner!.db.select().from(session).where(eq(session.userId, managedUser))).toEqual([]);
    await expect(runtime!.db.insert(session).values({
      userId: managedUser, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
    })).rejects.toThrow();
    await changeUser(runtime!.db, actor, { kind: "activate", id: managedUser });
    expect(await auth.api.getSession({ headers })).toBeNull();
    expect((await login()).status).toBe(200);

    const events = await owner!.db.select().from(event).where(eq(event.objectId, managedUser));
    expect(events.map((entry) => entry.type).sort()).toEqual([
      "user_activated", "user_created", "user_deactivated", "user_updated",
    ]);
    expect(events.every((entry) => entry.userId === actor.id)).toBe(true);
    expect(JSON.stringify(events).includes(borrower.password)).toBe(false);
  });

  it("ruller konto, credentials og deaktivering inklusive sessionssletning tilbage ved auditfejl", async () => {
    const before = await owner!.db.select({ id: account.id }).from(account);
    const sessions = await owner!.db.select({ id: session.id }).from(session).where(eq(session.userId, managedUser));
    expect(sessions).toHaveLength(1);
    await owner!.db.execute(sql`
      alter table events add constraint test_reject_user_audit
      check (type not in ('user_created', 'user_deactivated')) not valid
    `);
    try {
      await expect(changeUser(runtime!.db, actor, {
        kind: "create", input: { ...borrower, email: "rollback-user@example.test" },
      })).rejects.toThrow();
      await expect(changeUser(runtime!.db, actor, { kind: "deactivate", id: managedUser })).rejects.toThrow();
      expect(await listUsers(runtime!.db, "rollback-user")).toEqual([]);
      expect(await listUsers(runtime!.db, "redigeret")).toMatchObject([{ active: true }]);
      expect(await owner!.db.select({ id: account.id }).from(account)).toEqual(before);
      expect(await owner!.db.select({ id: session.id }).from(session).where(eq(session.userId, managedUser))).toEqual(sessions);
    } finally {
      await owner!.db.execute(sql`alter table events drop constraint test_reject_user_audit`);
    }
  });

  it("søger bogstaveligt efter tegn med SQL-betydning", async () => {
    const name = "O'Brien _%";
    await changeUser(runtime!.db, actor, { kind: "update", id: managedUser, input: { name, email: "ny@example.test" } });
    expect((await listUsers(runtime!.db, "'Brien _%")).map(row => row.id)).toEqual([managedUser]);
    expect(await listEquipment(runtime!.db, { q: "_%" })).toEqual([]);
  });

  it("bevarer deaktivering ved samtidig sessionsoprettelse", async () => {
    const creation = runtime!.db.insert(session).values({
      userId: managedUser, token: randomUUID(), expiresAt: new Date(Date.now() + 60000),
    });
    const [, deactivation] = await Promise.allSettled([
      creation, changeUser(runtime!.db, actor, { kind: "deactivate", id: managedUser }),
    ]);
    expect(deactivation.status).toBe("fulfilled");
    expect(await runtime!.db.select({ id: session.id }).from(session).where(eq(session.userId, managedUser))).toEqual([]);
  });

  it("bevarer én aktiv administrator ved samtidige deaktiveringer", async () => {
    const [second] = await owner!.db.insert(user).values({
      name: "Ekstra administrator", email: "second@example.test", role: "admin",
    }).returning();
    const results = await Promise.allSettled([actor, second].map(admin =>
      changeUser(runtime!.db, admin, { kind: "deactivate", id: admin.id })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((await listUsers(runtime!.db)).filter(member => member.role === "admin" && member.active)).toHaveLength(1);
    const inactive = results[0].status === "fulfilled" ? actor : second;
    await expect(changeEquipment(runtime!.db, inactive, { kind: "create", input })).rejects.toThrow("Administratoradgang");
  });

  it("modtager Pi-observationer idempotent, bundet til tokenets skab og med afgrænsede rettigheder", async () => {
    const token = await issueCabinetToken(owner!.db, { slug: "testskab", name: "Testskab" });
    const otherToken = await issueCabinetToken(owner!.db, { slug: "andetskab" });
    const testskab = await findCabinetByToken(runtime!.db, token);
    const andetskab = await findCabinetByToken(runtime!.db, otherToken);
    expect(testskab?.slug).toBe("testskab");
    expect(await findCabinetByToken(runtime!.db, "x".repeat(43))).toBeNull();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const observation = (id: string, modtaget_utc: string, data: object = { lukket: true }) =>
      ({ haendelse_uuid: id, skab: "testskab", emne: "laage/status", data, modtaget_utc });
    const batch = { skab: "testskab", haendelser: [
      observation(ids[0], "2026-11-28T10:00:00+00:00"), observation(ids[1], "2026-11-28T11:05:00.123456+01:00"),
      observation(ids[2], "2026-11-28T10:06:00+00:00", { lukket: "ja" }),
    ] };
    const now = new Date("2026-11-28T12:00:00Z");
    const expected = { kind: "ok", receipt: { modtaget: [ids[0], ids[1]], afvist: [{ haendelse_uuid: ids[2], aarsag: "Ugyldige data for emnet" }] } };
    expect(await receiveObservations(runtime!.db, testskab!, batch, now)).toEqual(expected);
    // Gensendelse efter tabt kvittering kvitteres igen uden dubletter.
    expect(await receiveObservations(runtime!.db, testskab!, batch, now)).toEqual(expected);
    const rows = await owner!.db.select().from(cabinetObservation).orderBy(cabinetObservation.observedAt);
    expect(rows.map((row) => [row.id, row.cabinetId, row.topic, row.data])).toEqual([
      [ids[0], testskab!.id, "laage/status", { lukket: true }], [ids[1], testskab!.id, "laage/status", { lukket: true }],
    ]);
    const [precise] = await owner!.db.execute<{ at: string }>(
      sql`select to_char(observed_at at time zone 'UTC', 'HH24:MI:SS.US') as at from cabinet_observations where id = ${ids[1]}`);
    expect(precise.at).toBe("10:05:00.123456");
    const [seen] = await owner!.db.select({ at: cabinet.lastObservedAt }).from(cabinet).where(eq(cabinet.id, testskab!.id));
    expect(seen.at?.toISOString()).toBe("2026-11-28T10:05:00.123Z");
    // En ældre hændelse, der sendes sent, flytter ikke seneste observation tilbage.
    await receiveObservations(runtime!.db, testskab!, { skab: "testskab", haendelser: [observation(randomUUID(), "2026-11-28T09:00:00Z")] }, now);
    const [still] = await owner!.db.select({ at: cabinet.lastObservedAt }).from(cabinet).where(eq(cabinet.id, testskab!.id));
    expect(still.at?.toISOString()).toBe("2026-11-28T10:05:00.123Z");
    // Et andet skab kan hverken overskrive eller få kvittering for testskabets hændelse.
    expect(await receiveObservations(runtime!.db, andetskab!, { skab: "andetskab", haendelser: [{ ...observation(ids[0], "2026-11-28T11:00:00Z"), skab: "andetskab" }] }, now))
      .toEqual({ kind: "ok", receipt: { modtaget: [], afvist: [{ haendelse_uuid: ids[0], aarsag: "Hændelses-id er brugt af et andet skab" }] } });
    expect(await receiveObservations(runtime!.db, andetskab!, batch, now)).toEqual({ kind: "wrong-cabinet" });
    const header = { schema: 3, locker_id: "01", boot_id: "a".repeat(32) };
    const native = [
      { ...observation(randomUUID(), "2026-11-28T11:59:50Z"), emne: "status", data: { ...header, online: true } },
      { ...observation(randomUUID(), "2026-11-28T11:59:55Z"), emne: "state",
        data: { ...header, door_known: true, door_closed: false, lock_ready: true } },
      { ...observation(randomUUID(), "2026-11-28T11:59:56Z"), emne: "climate",
        data: { ...header, temp_c: 22.5, humidity_pct: 44 } },
    ];
    expect(await receiveObservations(runtime!.db, testskab!, { skab: "testskab", haendelser: native }, now))
      .toEqual({ kind: "ok", receipt: { modtaget: native.map((r) => r.haendelse_uuid), afvist: [] } });
    const readings = (await latestCabinetReadings(runtime!.db)).get(testskab!.id)!;
    expect(readings.state?.data).toEqual(native[1].data);
    expect(describeCabinetState(readings, (date) => date.toISOString(), now))
      .toMatchObject({ door: { label: "Åben" }, esp32: { label: "Online" } });
    await receiveObservations(runtime!.db, testskab!, { skab: "testskab", haendelser: [{
      ...native[1], haendelse_uuid: randomUUID(), modtaget_utc: "2026-11-28T11:59:58Z",
      data: { ...native[1].data, door_known: false, door_closed: false },
    }] }, now);
    const lastDoor = (await monitorCabinets(runtime!.db, now)).find(({ id }) => id === testskab!.id)?.hardware.door;
    expect(lastDoor).toMatchObject({ label: "Ukendt", detail: expect.stringContaining("Sidst målt: Åben") });
    // Runtime-rollen kan hverken ændre tokens, skabsnavne eller gemte observationer.
    await expect(runtime!.db.update(cabinet).set({ ingestTokenHash: null }).where(eq(cabinet.id, testskab!.id))).rejects.toThrow();
    await expect(runtime!.db.update(cabinet).set({ slug: "andetskab2" }).where(eq(cabinet.id, testskab!.id))).rejects.toThrow();
    await expect(runtime!.db.update(cabinetObservation).set({ data: {} }).where(eq(cabinetObservation.id, ids[0]))).rejects.toThrow();
    await expect(runtime!.db.delete(cabinetObservation).where(eq(cabinetObservation.id, ids[0]))).rejects.toThrow();
    expect(Object.keys((await listCabinets(runtime!.db))[0])).not.toContain("ingestTokenHash");
    // Dashboardet får den nyeste måling pr. emne, også når en ældre ankommer senere.
    await receiveObservations(runtime!.db, testskab!, { skab: "testskab", haendelser: [
      observation(randomUUID(), "2026-11-28T10:10:00Z", { lukket: false }),
      { ...observation(randomUUID(), "2026-11-28T10:08:00Z", { status: "online" }), emne: "arduino/forbindelse" },
      observation(randomUUID(), "2026-11-28T10:09:00Z", { lukket: true }),
    ] }, now);
    const latest = (await latestCabinetReadings(runtime!.db)).get(testskab!.id);
    expect(latest?.["laage/status"]).toEqual({ data: { lukket: false }, observedAt: new Date("2026-11-28T10:10:00Z") });
    expect(latest?.["arduino/forbindelse"]?.data).toEqual({ status: "online" });
    expect(latest?.["laas/status"]).toBeUndefined();
    expect((await latestCabinetReadings(runtime!.db)).has(andetskab!.id)).toBe(false);
    // Et nyt token erstatter det gamle, og spærring virker med det samme.
    const rotated = await issueCabinetToken(owner!.db, { slug: "testskab" });
    expect(await findCabinetByToken(runtime!.db, token)).toBeNull();
    expect((await findCabinetByToken(runtime!.db, rotated))?.id).toBe(testskab!.id);
    expect((await owner!.db.select({ name: cabinet.name }).from(cabinet).where(eq(cabinet.id, testskab!.id)))[0].name).toBe("Testskab");
    await revokeCabinetToken(owner!.db, { slug: "testskab" });
    expect(await findCabinetByToken(runtime!.db, rotated)).toBeNull();
    await expect(revokeCabinetToken(owner!.db, { slug: "findesikke" })).rejects.toThrow("findes ikke");
    await expect(issueCabinetToken(owner!.db, { slug: "Skab 1" })).rejects.toThrow();
  });


  it("gemmer klimahistorik, begrænser retention og logger kun aktuelle tilstandsskift", async () => {
    const db = runtime!.db;
    const admin = (await listUsers(db)).find((member) => member.role === "admin" && member.active)!;
    const token = await issueCabinetToken(owner!.db, { slug: "klimaskab" });
    const target = (await findCabinetByToken(db, token))!;
    const now = new Date();
    const send = async (...haendelser: object[]) => receiveObservations(db, target, { skab: target.slug, haendelser }, now);
    const sample = (seconds: number, temp_c: number, humidity_pct = 43) => ({
      haendelse_uuid: randomUUID(), emne: "climate", skab: target.slug,
      modtaget_utc: new Date(+now - seconds * 1000).toISOString(),
      data: { schema: 3, locker_id: "01", boot_id: "a".repeat(32), temp_c, humidity_pct,
        sample_unix_s: Math.floor((+now - seconds * 1000) / 1000) },
    });
    const levels = async () => (await monitorCabinets(db, now)).find(({ id }) => id === target.id)!;
    const audit = () => db.select().from(event).where(eq(event.objectId, target.id));

    expect((await levels()).climate).toBeNull();
    expect((await cabinetClimateHistory(db, target.id, "hour", now)).points).toEqual([]);
    const critical = sample(70, 42);
    await send(critical);
    await send(critical);
    await send(sample(50, 39.5)); // forbliver kritisk med 1 °C hysterese
    // Pi-tid ligger efter den nyeste måling, men sensorens måletid ligger før.
    await send({ ...sample(60, 22), modtaget_utc: new Date(+now - 1000).toISOString() });
    expect((await levels()).climate?.temperature).toMatchObject({ value: 39.5, level: "critical" });
    expect((await audit()).map((r) => r.type)).toEqual(["cabinet_climate_changed"]);
    await send(sample(40, 39));
    expect((await levels()).climate?.temperature.level).toBe("warning");
    const result = await cabinetClimateHistory(db, target.id, "hour", now);
    expect(result.temperature).toEqual({ min: 22, max: 42, avg: (42 + 39.5 + 22 + 39) / 4 });
    expect(result.humidity).toEqual({ min: 43, max: 43, avg: 43 });
    expect((await monitorCabinets(db, new Date(+now + 120_000))).find(({ id }) => id === target.id)?.climate?.stale)
      .toBe(true);
    await expect(changeClimateLimits(db, { id: borrowerId, role: "borrower" }, target.id, {})).rejects.toThrow();
    await expect(changeClimateLimits(db, admin, target.id, { tempWarning: 50, tempCritical: 40,
      humidityWarning: 65, humidityCritical: 80 })).rejects.toThrow();
    const limits = { tempWarning: 48, tempCritical: 50, humidityWarning: 65, humidityCritical: 80 };
    await changeClimateLimits(db, admin, target.id, limits, now);
    await changeClimateLimits(db, admin, target.id, limits, now);
    expect((await levels()).climate?.temperature.level).toBe("normal");
    const activities = await audit();
    expect(activities.filter((r) => r.type === "cabinet_thresholds_updated")).toMatchObject([{ userId: admin.id }]);
    expect(activities.filter((r) => r.type === "cabinet_climate_changed")).toHaveLength(3);

    await owner!.db.insert(cabinetObservation).values({ id: randomUUID(), cabinetId: target.id, topic: "climate",
      data: critical.data, observedAt: new Date(+now - 91 * 86_400_000) });
    await expect(pruneMonitoring(db)).rejects.toThrow();
    expect(await pruneMonitoring(owner!.db)).toBeGreaterThanOrEqual(1);
    expect((await cabinetClimateHistory(db, target.id, "week", now)).temperature).toEqual(result.temperature);
  });


  it("afgrænser heartbeat med Azure-tid og behandler klimabatches i præcis målerækkefølge", async () => {
    const db = runtime!.db;
    const admin = (await listUsers(db)).find((member) => member.role === "admin" && member.active)!;
    const token = await issueCabinetToken(owner!.db, { slug: "vantid" });
    const target = (await findCabinetByToken(db, token))!;
    const now = new Date();
    const prefix = new Date(+now - 1000).toISOString().slice(0, -5);
    const climate = (micros: string, temp_c: number) => ({
      haendelse_uuid: randomUUID(), emne: "climate", skab: target.slug,
      modtaget_utc: `${prefix}.${micros}Z`,
      data: { schema: 3, locker_id: "01", boot_id: "a".repeat(32), temp_c, humidity_pct: 43 },
    });
    const first = climate("123100", 42);
    const next = climate("123300", 39);
    const heartbeat = { haendelse_uuid: randomUUID(), skab: target.slug, emne: "pi/heartbeat", data: {},
      modtaget_utc: new Date(+now + 45_000).toISOString() };
    const send = async (...haendelser: object[]) => receiveObservations(db, target, { skab: target.slug, haendelser }, now);
    await changeClimateLimits(db, admin, target.id, { tempWarning: 31, tempCritical: 40,
      humidityWarning: 65, humidityCritical: 80 }, now);
    const before = (await monitorCabinets(db, now)).find(({ id }) => id === target.id)!;
    expect(before.climate).toBeNull();
    expect(before.limits.tempWarning).toBe(31);
    expect(before.hardware).toMatchObject({ esp32: { label: "Ukendt" }, pi: { label: "Ukendt" } });
    await send(heartbeat, first, { ...first, data: { ...first.data, temp_c: 22 } });
    await send(next, climate("123200", 41));
    const read = async (when: Date) => (await monitorCabinets(db, when)).find(({ id }) => id === target.id)!;
    const current = await read(now);
    expect(current.lastContact).toBe(now.toISOString());
    expect(current.climate?.temperature).toMatchObject({ value: 39, level: "warning" });
    expect((await read(new Date(+now + 90_001))).hardware.pi.label).toBe("Offline");
    expect(await db.select().from(event).where(eq(event.objectId, target.id))).toHaveLength(3);
  });

  describe("RFID-registrering", () => {
    const key = randomBytes(32).toString("hex");

    async function fixture() {
      const suffix = randomBytes(5).toString("hex");
      const [administrator, first, second] = await owner!.db.insert(user).values([
        { role: "admin", name: "Stationsadmin", email: `${suffix}-admin@example.test` },
        { name: "Testlåner", email: `${suffix}-1@example.test` },
        { name: "Testlåner", email: `${suffix}-2@example.test` },
      ]).returning({ id: user.id, role: user.role });
      const db = runtime!.db;
      const station = `rfid-${suffix}`;
      const other = `reserve-${suffix}`;
      const token = await issueStationToken(owner!.db, station);
      const otherToken = await issueStationToken(owner!.db, other);
      const start = (id: string) => startRfidJob(db, administrator, id, station, key);
      const poll = () => pollRfidJob(db, token, station);
      async function scan() {
        const job = await poll();
        if (job.status !== 200) throw new Error("Der er ingen afventende registrering");
        return {
          station_id: station, session_id: job.body.session_id, scan_id: randomBytes(16).toString("hex"),
          uid: randomBytes(7).toString("hex").toUpperCase().match(/../g)!.join(":"),
        };
      }
      const expire = (id: string) => owner!.db.update(rfidJob).set({
        createdAt: new Date(Date.now() - 90_000), expiresAt: new Date(Date.now() - 30_000),
      }).where(eq(rfidJob.id, id));
      return { db, administrator, first, second, station, other, token, otherToken, start, poll, scan, expire };
    }

    it("gemmer en RFID-registrering og en klimaalarm samtidigt med adskilte tjenestetokens", async () => {
      const { db, token: stationToken, first, start, scan } = await fixture();
      const slug = "samdrift";
      const piToken = await issueCabinetToken(owner!.db, { slug });
      const cabinetOwner = (await findCabinetByToken(db, piToken))!;
      const now = new Date();
      await start(first.id);
      const submission = await scan();
      expect(await findCabinetByToken(db, stationToken)).toBeNull();
      expect(await receiveRfidScan(db, piToken, submission, key)).toEqual({ status: 401 });
      const [registered, ingested] = await Promise.all([
        receiveRfidScan(db, stationToken, submission, key),
        receiveObservations(db, cabinetOwner, { skab: slug, haendelser: [{
          haendelse_uuid: randomUUID(), skab: slug, emne: "climate", modtaget_utc: now.toISOString(),
          data: { schema: 3, locker_id: "01", boot_id: "a".repeat(32), temp_c: 41, humidity_pct: 43 },
        }] }, now),
      ]);
      expect(registered).toMatchObject({ status: 200, body: { status: "linked" } });
      expect(ingested).toMatchObject({ kind: "ok", receipt: { afvist: [] } });
      expect((await listEvents(db)).map((row) => row.type)).toEqual(expect.arrayContaining(["rfid_enrollment", "cabinet_climate_changed"]));
      expect((await monitorCabinets(db)).find((item) => item.id === cabinetOwner.id)?.climate?.temperature.level).toBe("critical");
    });

    it("isolerer stationstokens og håndhæver rotation og spærring", async () => {
      const { db, station, token, other, first, start, poll } = await fixture();
      expect(await poll()).toEqual({ status: 204 });
      expect(await pollRfidJob(db, token, other)).toEqual({ status: 403 });
      expect(await pollRfidJob(db, "0".repeat(43), station)).toEqual({ status: 401 });
      await expect(issueStationToken(owner!.db, station)).rejects.toThrow("allerede");
      await start(first.id);
      const rotated = await issueStationToken(owner!.db, station, "rotate");
      expect(await findRfidStation(db, token)).toBeUndefined();
      expect(await findRfidStation(db, rotated)).toBe(station);
      expect(await pollRfidJob(db, rotated, station)).toMatchObject({ status: 200 });
      await revokeStationToken(owner!.db, station);
      expect(await pollRfidJob(db, rotated, station)).toEqual({ status: 401 });
      expect((await rfidDashboard(db, first.id)).job?.state).toBe("cancelled");
      const renewed = await issueStationToken(owner!.db, station);
      expect(await pollRfidJob(db, renewed, station)).toEqual({ status: 204 });
      await expect(db.update(rfidStation).set({ tokenHash: null })).rejects.toThrow();
      expect((await listEvents(db)).filter((row) => row.type === "rfid_station_token" && row.description.endsWith(`(${station})`)))
        .toHaveLength(4);
    });

    it("serialiserer oprettelse og forskellige scans og genafspiller en tabt kvittering efter udløb", async () => {
      const { db, station, other, token, otherToken, administrator, first, second, poll, scan, expire } = await fixture();
      const creations = await Promise.allSettled([
        startRfidJob(db, administrator, first.id, station, key),
        startRfidJob(db, administrator, second.id, station, key),
      ]);
      expect(creations.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const winner = creations[0].status === "fulfilled" ? first : second;
      await expect(startRfidJob(db, administrator, winner.id, other, key)).rejects.toThrow("allerede");
      const pending = await poll();
      expect(pending.status).toBe(200);
      if (pending.status !== 200) throw new Error("Der er ingen afventende registrering");
      expect(pending.body).toMatchObject({ status: "pending", station_id: station, user_label: "Valgt bruger" });
      expect(Number.isInteger(pending.body.expires_at)).toBe(true);
      expect(pending.body.expires_at - Math.floor(Date.now() / 1_000)).toBeGreaterThan(0);
      expect(pending.body.expires_at - Math.floor(Date.now() / 1_000)).toBeLessThanOrEqual(60);
      const original = await scan();
      const competing = { ...original, scan_id: randomBytes(16).toString("hex") };
      expect(await receiveRfidScan(db, otherToken, original, key)).toEqual({ status: 403 });
      expect(await receiveRfidScan(db, otherToken, { ...original, station_id: other }, key)).toEqual({ status: 403 });
      const [a, b] = await Promise.all([receiveRfidScan(db, token, original, key), receiveRfidScan(db, token, competing, key)]);
      const accepted = a.status === 200 ? original : competing;
      const rejected = a.status === 200 ? competing : original;
      const linked = { status: 200, body: { ...accepted, status: "linked" } };
      const settled = {
        status: 409, body: { ...rejected, status: "rejected", final: true, reason: "session_completed" },
      };
      expect([a, b]).toEqual(a.status === 200 ? [linked, settled] : [settled, linked]);
      await expire(original.session_id);
      expect(await Promise.all([receiveRfidScan(db, token, accepted, key), receiveRfidScan(db, token, accepted, key)]))
        .toEqual([linked, linked]);
      expect(await receiveRfidScan(db, token, rejected, key)).toEqual(settled);
      expect(await receiveRfidScan(db, token, { ...accepted, uid: "11:22:33:44" }, key)).toEqual({ status: 409 });
      expect(await receiveRfidScan(db, token, { ...accepted, session_id: randomUUID() }, key)).toEqual({ status: 409 });
      expect(await receiveRfidScan(db, otherToken, { ...accepted, station_id: other }, key)).toEqual({ status: 403 });
      expect(await poll()).toEqual({ status: 204 });
      expect(await db.select().from(rfidReceipt).where(eq(rfidReceipt.jobId, original.session_id))).toHaveLength(2);
      const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, winner.id));
      expect(tag.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(tag.digest).not.toContain(accepted.uid);
      const audit = (await listEvents(db)).filter((row) => row.description.includes(original.session_id));
      expect(audit).toHaveLength(3);
      expect(audit.filter((row) => row.description.includes("RFID-brik tilknyttet via station"))).toHaveLength(1);
      expect(audit.every((row) => !row.description.includes(accepted.uid))).toBe(true);
      await expect(db.delete(rfidReceipt).where(eq(rfidReceipt.scanId, accepted.scan_id))).rejects.toThrow();
      await expect(owner!.db.update(rfidReceipt).set({ uidDigest: "a".repeat(64) })
        .where(eq(rfidReceipt.scanId, accepted.scan_id))).rejects.toThrow();
      await expect(startRfidJob(db, administrator, winner.id === first.id ? second.id : first.id, station, "x".repeat(64)))
        .rejects.toThrow("matcher ikke");
    });

    it("forhindrer genbrug af aktive, karantæneramte og tilbagekaldte UID'er", async () => {
      const { db, administrator, first, second, token, start, scan } = await fixture();
      await start(first.id);
      const original = await scan();
      expect(await receiveRfidScan(db, token, original, key)).toMatchObject({ status: 200 });
      const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, first.id));
      await expect(start(first.id)).rejects.toThrow("allerede");
      for (const state of ["active", "quarantined", "revoked"] as const) {
        if (state !== "active") await setRfidTagState(db, administrator, first.id, tag.id, state);
        await start(second.id);
        const duplicate = { ...await scan(), uid: original.uid };
        const response = { status: 409, body: { ...duplicate, status: "rejected", final: true, reason: "card_unavailable" } };
        expect(await receiveRfidScan(db, token, duplicate, key)).toEqual(response);
        expect(await receiveRfidScan(db, token, duplicate, key)).toEqual(response);
        expect((await rfidDashboard(db, second.id)).job).toMatchObject({ state: "cancelled", rejection: "card_unavailable" });
      }
      expect(await db.select().from(rfidTag).where(eq(rfidTag.digest, tag.digest)))
        .toEqual([expect.objectContaining({ userId: first.id, state: "revoked" })]);
      await expect(owner!.db.update(rfidTag).set({ userId: second.id }).where(eq(rfidTag.id, tag.id))).rejects.toThrow();
      await expect(db.update(rfidTag).set({ state: "active" }).where(eq(rfidTag.id, tag.id))).rejects.toThrow();
      expect((await listEvents(db)).filter((row) => row.type === "rfid_card_state" && row.description.includes(tag.id)))
        .toHaveLength(2);
    });

    it("afviser testhandlinger uden flag, gyldig administrator og korrekt brikejer", async () => {
      const { db, administrator, first, second, token, start, scan } = await fixture();
      await start(first.id);
      expect(await receiveRfidScan(db, token, await scan(), key)).toMatchObject({ status: 200 });
      const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, first.id));
      await setRfidTagState(db, administrator, first.id, tag.id, "revoked");

      vi.stubEnv("RFID_TEST_MODE", undefined);
      try {
        await expect(testRfidTag(db, administrator, first.id, tag.id, "reactivate")).rejects.toThrow("slået fra");
        vi.stubEnv("RFID_TEST_MODE", "TRUE");
        await expect(testRfidTag(db, administrator, first.id, tag.id, "release")).rejects.toThrow("slået fra");
        expect(await db.execute(sql`
          select public.transition_rfid_test_card(${administrator.id}, ${first.id}, ${tag.id}, 'release') as outcome
        `)).toEqual([expect.objectContaining({ outcome: "denied" })]);

        vi.stubEnv("RFID_TEST_MODE", "true");
        await expect(testRfidTag(db, first, first.id, tag.id, "release")).rejects.toThrow("Administratoradgang");
        await expect(testRfidTag(db, { ...first, role: "admin" }, first.id, tag.id, "reactivate")).rejects.toThrow();
        await expect(testRfidTag(db, administrator, second.id, tag.id, "release")).rejects.toThrow("reserveret");
        await expect(db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('skab.rfid_test_mode', 'true', true)`);
          await tx.update(rfidTag).set({ state: "active" }).where(eq(rfidTag.id, tag.id));
        })).rejects.toThrow();
        expect((await rfidDashboard(db, first.id)).tags).toEqual([
          expect.objectContaining({ id: tag.id, state: "revoked", releasedAt: null }),
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("genaktiverer samme tilknytning og frigiver til ny registrering med uændret historik", async () => {
      const { db, administrator, first, second, token, start, scan } = await fixture();
      await start(first.id);
      const original = await scan();
      const receipt = await receiveRfidScan(db, token, original, key);
      expect(receipt).toMatchObject({ status: 200 });
      const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, first.id));
      await setRfidTagState(db, administrator, first.id, tag.id, "revoked");

      vi.stubEnv("RFID_TEST_MODE", "true");
      try {
        await testRfidTag(db, administrator, first.id, tag.id, "reactivate");
        expect((await rfidDashboard(db, first.id)).tags).toEqual([
          expect.objectContaining({ id: tag.id, state: "active", releasedAt: null }),
        ]);
        await expect(testRfidTag(db, administrator, first.id, tag.id, "release")).rejects.toThrow("tilbagekaldt");
        await setRfidTagState(db, administrator, first.id, tag.id, "revoked");
        const competing = await Promise.allSettled([
          testRfidTag(db, administrator, first.id, tag.id, "release"),
          testRfidTag(db, administrator, first.id, tag.id, "release"),
        ]);
        expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        await expect(testRfidTag(db, administrator, first.id, tag.id, "reactivate")).rejects.toThrow("reserveret");
      } finally {
        vi.unstubAllEnvs();
      }

      await start(second.id);
      const next = { ...await scan(), uid: original.uid };
      expect(await receiveRfidScan(db, token, next, key)).toMatchObject({ status: 200 });
      expect(await receiveRfidScan(db, token, original, key)).toEqual(receipt);
      expect(await db.select().from(rfidTag).where(eq(rfidTag.digest, tag.digest))).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: tag.id, userId: first.id, state: "revoked", releasedAt: expect.any(Date) }),
        expect.objectContaining({ userId: second.id, state: "active", releasedAt: null }),
      ]));
      const audit = (await listEvents(db)).filter((row) => row.type === "rfid_card_state" && row.description.includes(tag.id));
      expect(audit.filter((row) => row.description.includes("testtilstand")).map((row) => row.description)).toEqual(
        expect.arrayContaining([expect.stringContaining("genaktiveret"), expect.stringContaining("frigivet")]),
      );
      expect(audit).toHaveLength(4);
    });

    it("afviser genaktivering med en anden brik og ruller frigivelse tilbage ved auditfejl", async () => {
      const { db, administrator, first, token, start, scan } = await fixture();
      await start(first.id);
      expect(await receiveRfidScan(db, token, await scan(), key)).toMatchObject({ status: 200 });
      const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, first.id));
      await setRfidTagState(db, administrator, first.id, tag.id, "revoked");
      await start(first.id);
      expect(await receiveRfidScan(db, token, await scan(), key)).toMatchObject({ status: 200 });

      vi.stubEnv("RFID_TEST_MODE", "true");
      const raw = owner!.db;
      try {
        await expect(testRfidTag(db, administrator, first.id, tag.id, "reactivate")).rejects.toThrow("anden registreret brik");
        await raw.execute(sql`alter table events add constraint test_rfid_release_audit_failure
          check (description not like 'RFID-brik frigivet til genregistrering i testtilstand%') not valid`);
        try {
          await expect(testRfidTag(db, administrator, first.id, tag.id, "release")).rejects.toThrow();
          expect((await rfidDashboard(db, first.id)).tags)
            .toContainEqual(expect.objectContaining({ id: tag.id, state: "revoked", releasedAt: null }));
        } finally {
          await raw.execute(sql`alter table events drop constraint test_rfid_release_audit_failure`);
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("gemmer endelige afvisninger for udløb, annullering og inaktiv låner", async () => {
      const { db, administrator, first, second, token, start, poll, scan, expire } = await fixture();
      await start(first.id);
      const expired = await scan();
      await expire(expired.session_id);
      expect(await poll()).toEqual({ status: 204 });
      const assertFinal = async (item: typeof expired, reason: string) => {
        const expected = { status: 410, body: { ...item, status: "rejected", final: true, reason } };
        expect(await receiveRfidScan(db, token, item, key)).toEqual(expected);
        expect(await receiveRfidScan(db, token, item, key)).toEqual(expected);
        expect(await db.select().from(rfidReceipt).where(eq(rfidReceipt.scanId, item.scan_id)))
          .toEqual([expect.objectContaining({ reason })]);
      };
      await assertFinal(expired, "session_expired");
      expect((await rfidDashboard(db, first.id)).job?.state).toBe("expired");

      await start(first.id);
      const cancelled = await scan();
      await cancelRfidJob(db, administrator, first.id, cancelled.session_id);
      await assertFinal(cancelled, "session_cancelled");

      await start(second.id);
      const inactive = await scan();
      await changeUser(db, administrator, { kind: "deactivate", id: second.id });
      await assertFinal(inactive, "user_inactive");
      await expect(start(second.id)).rejects.toThrow("aktiv låner");
      await changeUser(db, administrator, { kind: "activate", id: second.id });
      await assertFinal(inactive, "user_inactive");
    });

    it("ruller brik, session og kvittering tilbage hvis auditindsættelse fejler", async () => {
      const { db, first, token, start, scan } = await fixture();
      await start(first.id);
      const original = await scan();
      const raw = owner!.db;
      await raw.execute(sql`alter table events add constraint test_rfid_audit_failure
        check (description not like 'RFID-brik tilknyttet via station%') not valid`);
      try {
        await expect(receiveRfidScan(db, token, original, key)).rejects.toThrow();
        expect((await rfidDashboard(db, first.id)).job?.state).toBe("pending");
        expect(await db.select().from(rfidTag).where(eq(rfidTag.userId, first.id))).toHaveLength(0);
        expect(await db.select().from(rfidReceipt).where(eq(rfidReceipt.scanId, original.scan_id))).toHaveLength(0);
      } finally {
        await raw.execute(sql`alter table events drop constraint test_rfid_audit_failure`);
      }
      expect(await receiveRfidScan(db, token, original, key)).toMatchObject({ status: 200 });
      expect((await rfidDashboard(db, first.id)).job?.state).toBe("completed");
    });

    it("kræver en aktiv administrator og binder annullering til brugeren", async () => {
      const { db, administrator, first, second, station, start, scan } = await fixture();
      await expect(startRfidJob(db, null, first.id, station, key)).rejects.toThrow();
      await expect(startRfidJob(db, first, first.id, station, key)).rejects.toThrow();
      await start(first.id);
      const pending = await scan();
      await expect(cancelRfidJob(db, administrator, second.id, pending.session_id)).rejects.toThrow();
      await owner!.db.update(user).set({ active: false }).where(eq(user.id, administrator.id));
      await expect(cancelRfidJob(db, administrator, first.id, pending.session_id)).rejects.toThrow();
      await expect(setRfidTagState(db, administrator, first.id, randomUUID(), "revoked")).rejects.toThrow();
      expect((await rfidDashboard(db, first.id)).job?.state).toBe("pending");
    });
  });
});
