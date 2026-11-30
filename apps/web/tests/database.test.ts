import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectDatabase } from "../db/client";
import { account, cabinet, cabinetObservation, equipment, event, loan, rfidJob, rfidReceipt, rfidStation, rfidTag, session, user } from "../db/schema";
import { createAuth } from "../lib/auth";
import { changeEquipment, dashboardMetrics, findEquipment, listCabinets, listEquipment, listEvents, listLoans, listUsers, readData } from "../lib/data";
import { findCabinetByToken, receiveObservations } from "../lib/pi-ingest";
import { cancelRfidJob, findRfidStation, pendingRfidJob, receiveRfidScan, rfidDashboard, setRfidTagState, startRfidJob } from "../lib/rfid-station";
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
    // Runtime-rollen kan hverken ændre tokens, skabsnavne eller gemte observationer.
    await expect(runtime!.db.update(cabinet).set({ ingestTokenHash: null }).where(eq(cabinet.id, testskab!.id))).rejects.toThrow();
    await expect(runtime!.db.update(cabinet).set({ slug: "andetskab2" }).where(eq(cabinet.id, testskab!.id))).rejects.toThrow();
    await expect(runtime!.db.update(cabinetObservation).set({ data: {} }).where(eq(cabinetObservation.id, ids[0]))).rejects.toThrow();
    await expect(runtime!.db.delete(cabinetObservation).where(eq(cabinetObservation.id, ids[0]))).rejects.toThrow();
    expect(Object.keys((await listCabinets(runtime!.db))[0])).not.toContain("ingestTokenHash");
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

  it("registrerer en stationsbrik atomisk og genafspiller kvitteringen efter udløb", async () => {
    const db = runtime!.db;
    const administrator = (await listUsers(db)).find((row) => row.role === "admin" && row.active)!;
    const register = (suffix: string) => changeUser(db, administrator, {
      kind: "create", input: { name: "Stationslåner", email: `station-${suffix}@example.test`, password },
    });
    const first = await register("first");
    const second = await register("second");
    const station = "enroller-01";
    const token = await issueStationToken(owner!.db, station);
    const otherToken = await issueStationToken(owner!.db, "enroller-02");
    const key = randomBytes(32).toString("hex");
    expect(await findRfidStation(db, token)).toBe(station);
    expect(await pendingRfidJob(db, station)).toBeUndefined();
    await expect(startRfidJob(db, { id: first, role: "borrower" }, first, station)).rejects.toThrow();
    await startRfidJob(db, administrator, first, station);
    await expect(startRfidJob(db, administrator, second, station)).rejects.toThrow("allerede");
    const pending = (await pendingRfidJob(db, station))!;
    expect(pending.expires_at - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(60);
    const scan = { station_id: station, session_id: pending.session_id, scan_id: "a".repeat(32), uid: "04:00:AB:CD" };
    expect(await receiveRfidScan(db, otherToken, scan, key)).toEqual({ status: 403 });
    const received = await Promise.all([receiveRfidScan(db, token, scan, key), receiveRfidScan(db, token, scan, key)]);
    const linked = { status: 200, body: { ...scan, status: "linked" } };
    expect(received).toEqual([linked, linked]);
    await owner!.db.update(rfidJob).set({
      createdAt: new Date(Date.now() - 90_000), expiresAt: new Date(Date.now() - 30_000),
    }).where(eq(rfidJob.id, scan.session_id));
    expect(await receiveRfidScan(db, token, scan, key)).toEqual(linked);
    expect(await pendingRfidJob(db, station)).toBeUndefined();
    expect(await db.select().from(rfidReceipt).where(eq(rfidReceipt.jobId, scan.session_id))).toHaveLength(1);
    const [tag] = await db.select().from(rfidTag).where(eq(rfidTag.userId, first));
    expect(tag.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(tag.digest).not.toContain(scan.uid);
    expect((await listEvents(db)).filter((row) => row.description === "RFID-brik tilknyttet via station")).toHaveLength(1);

    await setRfidTagState(db, administrator, first, tag.id, "quarantined");
    await setRfidTagState(db, administrator, first, tag.id, "revoked");
    await startRfidJob(db, administrator, second, station);
    const duplicate = { ...scan, session_id: (await pendingRfidJob(db, station))!.session_id, scan_id: "b".repeat(32) };
    expect(await receiveRfidScan(db, token, duplicate, key)).toEqual({
      status: 409, body: { ...duplicate, status: "rejected", final: true },
    });
    await setRfidTagState(db, administrator, first, tag.id, "active");
    expect((await rfidDashboard(db, first)).tags[0].state).toBe("active");

    await startRfidJob(db, administrator, second, station);
    const cancelled = { ...duplicate, session_id: (await pendingRfidJob(db, station))!.session_id, scan_id: "c".repeat(32) };
    await cancelRfidJob(db, administrator, second, cancelled.session_id);
    expect(await receiveRfidScan(db, token, cancelled, key)).toEqual({
      status: 410, body: { ...cancelled, status: "rejected", final: true },
    });
    await startRfidJob(db, administrator, second, station);
    const expiring = { ...duplicate, session_id: (await pendingRfidJob(db, station))!.session_id, scan_id: "d".repeat(32) };
    await owner!.db.update(rfidJob).set({
      createdAt: new Date(Date.now() - 90_000), expiresAt: new Date(Date.now() - 30_000),
    }).where(eq(rfidJob.id, expiring.session_id));
    expect(await receiveRfidScan(db, token, expiring, key)).toMatchObject({ status: 410 });
    await revokeStationToken(owner!.db, station);
    expect(await receiveRfidScan(db, token, scan, key)).toEqual({ status: 401 });
    await expect(db.update(rfidStation).set({ tokenHash: null })).rejects.toThrow();
  });

});
