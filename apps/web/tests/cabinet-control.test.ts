import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectDatabase } from "../db/client";
import { cabinet, cabinetControl, cabinetJournal, equipment, loan, rfidTag, user } from "../db/schema";
import { cabinetControlRequest, cabinetReconciliation, reconcileCabinet } from "../lib/cabinet-control";
import { cabinetCommand, type CabinetJournalEvent, type CabinetWireState } from "../lib/cabinet-control-protocol";
import { digestUid } from "../lib/rfid-protocol";

const ownerUrl = process.env.TEST_CONTROL_OWNER_URL;
const appUrl = process.env.TEST_CONTROL_APP_URL;
const random = () => randomBytes(16).toString("hex");
const uid = "11:22:33:44";
const key = random();
const header = { schema: 3 as const, locker_id: "01", boot_id: random() };

describe.skipIf(!ownerUrl || !appUrl)("skabsstyring på separat PostgreSQL 17", () => {
  const ownerDb = ownerUrl ? connectDatabase(ownerUrl) : null;
  const app = appUrl ? connectDatabase(appUrl) : null;
  let databaseCabinet: { id: string; slug: string };
  let admin: { id: string; role: string };
  let borrower: { id: string; role: string };
  let itemId: string;
  let sequence = 0;
  let uptime = 10;
  let state: CabinetWireState;
  const calls = (body: unknown) => cabinetControlRequest(app!.db, databaseCabinet, cabinetCommand.parse(body));
  const fixtureState = (changes: Partial<CabinetWireState> = {}): CabinetWireState => ({
    ...header, phase: "idle", session_id: "", recovery_id: "", capture_id: "", pending_request_id: "",
    journal_count: 0, door_known: true, door_closed: true, lock_ready: true, storage_ok: true,
    simulated: false, light_on: false, uptime_ms: uptime++, ...changes,
  });
  const entry = (kind: CabinetJournalEvent["type"], changes: Partial<CabinetJournalEvent> = {}): CabinetJournalEvent => ({
    ...header, type: kind, event_id: random(), sequence: ++sequence, uptime_ms: uptime++,
    detail: "", session_id: "", request_id: "", capture_id: "", uid: "", door_closed: true, simulated: false, ...changes,
  });
  const journal = (event: CabinetJournalEvent) => calls({ kind: "journal", event });
  const draftRequest = (card = uid) => ({ ...header, request_id: random(), uid: card, timeout_ms: 10000, simulated: false });
  const access = (request: ReturnType<typeof draftRequest>, wire = fixtureState({ pending_request_id: request.request_id })) =>
    calls({ kind: "access", state: wire, request, camera_labels: ["tom", "usb_stik"] });

  beforeAll(async () => {
    vi.stubEnv("RFID_UID_SECRET", key);
    if ((await ownerDb!.db.select().from(user)).length) throw new Error("Kræver tom skabsstyringsdatabase");
    [admin, borrower] = await ownerDb!.db.insert(user).values([
      { name: "Testadmin", email: "control-admin@example.test", role: "admin" },
      { name: "Testlåner", email: "control-borrower@example.test" },
    ]).returning({ id: user.id, role: user.role });
    const [item] = await ownerDb!.db.insert(equipment).values({ name: "Test USB", category: "Test" }).returning();
    itemId = item.id;
    const [target] = await ownerDb!.db.insert(cabinet).values({ name: "Testskab", slug: "control" }).returning();
    databaseCabinet = { id: target.id, slug: target.slug! };
    await ownerDb!.db.insert(cabinetControl).values({ cabinetId: target.id, equipmentId: itemId, cameraLabel: "usb_stik" });
    await ownerDb!.db.insert(rfidTag).values({ userId: borrower.id, digest: digestUid(uid, key) });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await Promise.all([ownerDb?.close(), app?.close()]);
  });

  it("journalfører 11 poster og kræver en eksplicit afstemning før Recovery → Idle", async () => {
    const recovery_id = random();
    state = fixtureState({ phase: "recovery", recovery_id, journal_count: 11 });
    const legacy = entry("session_confirmed", { detail: "accepted", session_id: random(), request_id: random(),
      capture_id: random(), uid, boot_id: random() });
    const queue = [legacy, ...Array.from({ length: 10 }, () => entry("door_closed"))];
    const reconcile = async () => {
      const dashboard = await cabinetReconciliation(app!.db, databaseCabinet.id);
      return reconcileCabinet(app!.db, admin, databaseCabinet.id, {
        present: true, note: "Fysisk kontrol i test", lastEventId: dashboard!.lastEventId, state,
      });
    };
    expect(await calls({ kind: "sync", state })).toMatchObject({ recovery: null });
    await expect(reconcile()).rejects.toThrow("journalsynkronisering");
    await expect(reconcileCabinet(app!.db, borrower, databaseCabinet.id,
      { present: true, note: "Afvis", lastEventId: "", state })).rejects.toThrow();
    expect(await journal(legacy)).toMatchObject({ stored: true, committed: false, boot_id: legacy.boot_id });
    await reconcile();
    expect(await journal(legacy)).toMatchObject({ stored: true, committed: true, cloud_synced: true });
    for (const event of queue.slice(1)) {
      expect(await journal(event)).toMatchObject({ stored: true, committed: false, event_id: event.event_id });
      expect(await journal(event)).toMatchObject({ stored: true, event_id: event.event_id });
    }
    await expect(journal({ ...queue[1], detail: "forkert" })).rejects.toThrow("andet indhold");
    expect(await app!.db.select().from(cabinetJournal)).toHaveLength(11);
    state = fixtureState({ phase: "recovery", recovery_id });
    expect(await calls({ kind: "sync", state })).toMatchObject({ recovery: null });
    await reconcile();
    expect(await calls({ kind: "sync", state })).toMatchObject({ recovery: { confirmed: true, recovery_id } });
    expect(await calls({ kind: "sync", state: fixtureState({ phase: "recovery", recovery_id: random() }) }))
      .toMatchObject({ recovery: null });
    await journal(entry("recovery_resolved"));
    expect(await calls({ kind: "sync", state: fixtureState() })).toMatchObject({ recovery: null });
    expect(await app!.db.select().from(loan)).toHaveLength(0);
  });

  it("afviser forsinket og modstridende skabstilstand uden at afvise timerens overløb", async () => {
    const boot_id = random();
    const before = fixtureState({ boot_id, uptime_ms: 0xfffffffe, door_closed: false });
    expect(await calls({ kind: "sync", state: before })).toMatchObject({ recovery: null });
    await expect(calls({ kind: "sync", state: { ...before, door_closed: true } })).rejects.toThrow("modstridende");
    const after = { ...before, uptime_ms: 1 };
    expect(await calls({ kind: "sync", state: after })).toMatchObject({ recovery: null });
    expect(await calls({ kind: "sync", state: after })).toMatchObject({ recovery: null });
    const stale = { ...before, uptime_ms: 0xffffffff, door_closed: true };
    await expect(calls({ kind: "sync", state: stale })).rejects.toThrow("Forældet");
    await expect(cabinetControlRequest(app!.db, databaseCabinet, { kind: "sync", state: after },
      new Date(Date.now() + 13_000))).rejects.toThrow("Forældet");
    expect((await cabinetReconciliation(app!.db, databaseCabinet.id))?.state).toEqual(after);
  });

  it("autoriserer kun aktive kort og committer hvert udlån og hver aflevering én gang efter billedbekræftelse", async () => {
    expect(await access(draftRequest("AA:BB:CC:DD"))).toMatchObject({ granted: false });
    expect(await access(draftRequest(), fixtureState({ door_closed: false }))).toMatchObject({ granted: false });
    for (const action of ["loan", "return"] as const) {
      const request = draftRequest();
      const awaiting = await access(request);
      expect(await awaiting).toMatchObject({ granted: true, action, session_saved: true });
      if (!("session_id" in awaiting) || !awaiting.session_id) throw new Error("Mangler session");
      expect(await access(request)).toMatchObject({ session_id: awaiting.session_id });
      const scope = { session_id: awaiting.session_id, request_id: request.request_id, uid };
      const capture_id = random();
      const captureState = fixtureState({ phase: "awaiting_capture", session_id: scope.session_id, capture_id, light_on: true });
      await expect(calls({ kind: "plan", state: captureState })).rejects.toThrow("billedanmodning");
      await journal(entry("unlock_authorized", { ...scope, detail: action }));
      await journal(entry("door_opened", { ...scope, door_closed: false }));
      await journal(entry("door_closed", scope));
      await journal(entry("capture_planned", { ...scope, capture_id }));
      expect(await calls({ kind: "plan", state: captureState })).toMatchObject({ expected: action === "loan" ? "tom" : "usb_stik" });
      expect(await calls({ kind: "capture", state: captureState, result: { capture_id, outcome: "accepted", frame: `${capture_id}.jpg` } }))
        .toMatchObject({ candidate_saved: true });
      expect(await calls({ kind: "sync", state: { ...captureState, phase: "awaiting_result", uptime_ms: uptime++ } }))
        .toMatchObject({ result: { capture_id, outcome: "accepted" } });
      const confirmed = entry("session_confirmed", { ...scope, capture_id, detail: "accepted" });
      for (const result of await Promise.all([journal(confirmed), journal(confirmed)])) {
        expect(result).toMatchObject({ committed: true, cloud_synced: true });
      }
      const loans = await app!.db.select().from(loan).where(eq(loan.equipmentId, itemId));
      expect(loans).toHaveLength(1);
      expect(loans[0].status).toBe(action === "loan" ? "active" : "returned");
    }
    await ownerDb!.db.update(rfidTag).set({ state: "revoked" }).where(eq(rfidTag.userId, borrower.id));
    expect(await access(draftRequest())).toMatchObject({ granted: false });
  });
});
