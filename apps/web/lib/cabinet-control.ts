import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { cabinet, cabinetAccess, cabinetCapture, cabinetControl, cabinetJournal, equipment, event, loan, rfidTag, user } from "../db/schema.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import type { CabinetCommand, CabinetJournalEvent, CabinetWireState, RecoveryCommand } from "./cabinet-control-protocol.ts";
import type { IngestCabinet } from "./pi-ingest.ts";
import { digestUid, rfidUidKey } from "./rfid-protocol.ts";
import { lockRfidAccounts, verifyUidKey } from "./rfid-station.ts";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Control = typeof cabinetControl.$inferSelect;
type Access = typeof cabinetAccess.$inferSelect;
const stateTtlMs = 12_000;
const dueMs = 24 * 60 * 60 * 1000;

export class CabinetConflict extends Error {}
export class CabinetScopeError extends Error {}

async function lockControl(tx: Tx, id: string) {
  await tx.execute(sql`insert into cabinet_control (cabinet_id) values (${id}) on conflict do nothing`);
  const [control] = await tx.select().from(cabinetControl).where(eq(cabinetControl.cabinetId, id)).for("update");
  return control;
}

async function rememberState(tx: Tx, control: Control, state: CabinetWireState, now: Date) {
  const prior = control.state;
  if (prior?.boot_id === state.boot_id) {
    // The device uses a 32-bit uptime counter. Accept forward progress across its wrap,
    // but do not let an older snapshot refresh the state or authorize a command.
    const delta = (state.uptime_ms - prior.uptime_ms) >>> 0;
    if (delta === 0) {
      const age = control.seenAt ? now.getTime() - control.seenAt.getTime() : stateTtlMs;
      return age >= 0 && age < stateTtlMs && isDeepStrictEqual(state, prior);
    }
    if (delta >= 0x80000000) return false;
  }
  await tx.update(cabinetControl).set({ state, seenAt: now }).where(eq(cabinetControl.cabinetId, control.cabinetId));
  return true;
}

function doorSafe(state: CabinetWireState) {
  return state.door_known && state.door_closed && state.storage_ok;
}

function envelope(state: CabinetWireState) {
  return { schema: state.schema, locker_id: state.locker_id, boot_id: state.boot_id };
}

async function audit(tx: Tx, id: string, userId: string | null, description: string) {
  await tx.insert(event).values({ type: "cabinet_access", objectId: id, userId, description });
}

async function activeLoan(tx: Tx, equipmentId: string) {
  const [current] = await tx.select().from(loan).where(and(eq(loan.equipmentId, equipmentId), eq(loan.status, "active")));
  return current;
}

async function currentSession(tx: Tx, id: string) {
  const [session] = await tx.select().from(cabinetAccess).where(and(eq(cabinetAccess.cabinetId, id), eq(cabinetAccess.status, "open")));
  return session;
}

async function changeLoan(tx: Tx, equipmentId: string, userId: string, action: "loan" | "return", now: Date) {
  const [item] = await tx.select({ status: equipment.status }).from(equipment).where(eq(equipment.id, equipmentId)).for("update");
  if (!item) return false;
  const current = await activeLoan(tx, equipmentId);
  if (action === "loan") {
    if (item.status !== "available" || current) return false;
    const [newLoan] = await tx.execute<{ id: string }>(sql`insert into loans (equipment_id, user_id, due_at)
      values (${equipmentId}, ${userId}, ${new Date(now.getTime() + dueMs).toISOString()}::timestamptz) returning id`);
    await tx.insert(event).values({ type: "loan_created", objectId: newLoan.id, userId, description: "Udlån registreret ved skab" });
  } else {
    if (current?.userId !== userId) return false;
    await tx.update(loan).set({ status: "returned", returnedAt: sql`clock_timestamp()` }).where(eq(loan.id, current.id));
    await tx.insert(event).values({ type: "loan_returned", objectId: current.id, userId, description: "Aflevering registreret ved skab" });
  }
  return true;
}

async function needsReview(tx: Tx, id: string) {
  const [row] = await tx.select({ id: cabinetJournal.eventId }).from(cabinetJournal)
    .where(and(eq(cabinetJournal.cabinetId, id), eq(cabinetJournal.needsReview, true))).limit(1);
  return Boolean(row);
}

async function authorize(tx: Tx, control: Control, { request, state, camera_labels }: Extract<CabinetCommand, { kind: "access" }>, now: Date) {
  const id = control.cabinetId;
  const base = { ...envelope(state), request_id: request.request_id };
  const denied = { ...base, granted: false as const };
  if (state.boot_id !== request.boot_id || state.pending_request_id !== request.request_id ||
      state.phase !== "idle" || state.journal_count !== 0 || state.session_id ||
      !doorSafe(state) || !state.lock_ready || state.simulated || request.simulated) return denied;
  const key = rfidUidKey();
  // Shares the card/account lifecycle lock with enrollment and revocation.
  await lockRfidAccounts(tx);
  await verifyUidKey(tx, key);
  const digest = digestUid(request.uid, key);
  const [existing] = await tx.select().from(cabinetAccess).where(and(eq(cabinetAccess.cabinetId, id),
    eq(cabinetAccess.bootId, state.boot_id), eq(cabinetAccess.requestId, request.request_id)));
  const grant = (session: Access) => ({
    ...base, granted: true as const, gateway_ready: true, session_saved: true, simulated: false,
    session_id: session.id, action: session.action,
  });
  const [person] = await tx.select({ id: user.id }).from(rfidTag).innerJoin(user, eq(rfidTag.userId, user.id))
    .where(and(eq(rfidTag.digest, digest), eq(rfidTag.state, "active"), eq(user.role, "borrower"), eq(user.active, true)));

  if (existing) {
    return existing.status === "open" && existing.digest === digest && person?.id === existing.userId &&
      existing.cameraLabel && camera_labels.includes(existing.cameraLabel) && camera_labels.includes("tom") &&
      now.getTime() - existing.createdAt.getTime() < request.timeout_ms ? grant(existing) : denied;
  }
  const inFlight = await currentSession(tx, id);
  const unresolved = await needsReview(tx, id);
  // A committed unlock journal is required before a pulse. A fresh idle/empty
  // report from the same boot can therefore retire a lost approval without an unlock record.
  if (inFlight && inFlight.bootId === state.boot_id && now.getTime() - inFlight.createdAt.getTime() >= request.timeout_ms) {
    const [unlock] = await tx.select({ id: cabinetJournal.eventId }).from(cabinetJournal).where(and(
      eq(cabinetJournal.cabinetId, id), eq(cabinetJournal.sessionId, inFlight.id), eq(cabinetJournal.kind, "unlock_authorized"),
    ));
    if (!unlock) {
      await tx.update(cabinetAccess).set({ status: "abandoned" }).where(eq(cabinetAccess.id, inFlight.id));
      inFlight.status = "abandoned";
      await audit(tx, id, inFlight.userId, `Ubrugt adgangsbeslutning udløbet (${inFlight.id})`);
    }
  }
  let action: Access["action"] = null;
  if (!unresolved && inFlight?.status !== "open" && person && control.equipmentId && control.cameraLabel &&
      camera_labels.includes(control.cameraLabel) && camera_labels.includes("tom")) {
    const [item] = await tx.select({ status: equipment.status }).from(equipment).where(eq(equipment.id, control.equipmentId)).for("update");
    const current = await activeLoan(tx, control.equipmentId);
    if (current?.userId === person.id) action = "return";
    else if (!current && item?.status === "available") action = "loan";
  }
  const [saved] = await tx.insert(cabinetAccess).values({
    id: randomBytes(16).toString("hex"), cabinetId: id, requestId: request.request_id, bootId: state.boot_id,
    status: action ? "open" : "denied", action, userId: person?.id, equipmentId: control.equipmentId,
    cameraLabel: control.cameraLabel, digest,
  }).returning();
  await audit(tx, id, saved.userId, `RFID-adgang ${action ? "godkendt" : "afvist"} (${request.request_id})`);
  return action ? grant(saved) : denied;
}

async function cameraSession(tx: Tx, id: string, state: CabinetWireState) {
  if (state.phase !== "awaiting_capture" || !state.light_on || !doorSafe(state) || state.simulated) return;
  const session = await currentSession(tx, id);
  if (!session || session.id !== state.session_id || session.bootId !== state.boot_id) return;
  const rows = await tx.select({ kind: cabinetJournal.kind, data: cabinetJournal.data }).from(cabinetJournal).where(and(
    eq(cabinetJournal.cabinetId, id), eq(cabinetJournal.sessionId, session.id),
  ));
  const same = rows.filter(({ data }) => data.boot_id === state.boot_id && data.request_id === session.requestId);
  const unlock = same.find(({ kind }) => kind === "unlock_authorized");
  const plan = same.find(({ kind, data }) => kind === "capture_planned" && data.capture_id === state.capture_id && data.door_closed);
  const opened = same.filter(({ kind }) => kind === "door_opened").sort((a, b) => b.data.sequence - a.data.sequence)[0];
  if (unlock && opened && plan && unlock.data.sequence < opened.data.sequence && opened.data.sequence < plan.data.sequence) {
    return session;
  }
}

async function journal(tx: Tx, id: string, input: CabinetJournalEvent, now: Date) {
  const { uid, ...data } = input;
  const card = uid ? digestUid(uid, rfidUidKey()) : null;
  const fingerprint = createHash("sha256").update(JSON.stringify({ data, card })).digest("hex");
  const [existing] = await tx.select().from(cabinetJournal)
    .where(and(eq(cabinetJournal.cabinetId, id), eq(cabinetJournal.eventId, input.event_id)));
  const ack = (committed: boolean) => ({
    schema: input.schema, locker_id: input.locker_id, boot_id: input.boot_id, event_id: input.event_id,
    stored: true, committed, cloud_synced: true,
  });
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw new CabinetConflict("Event-ID har allerede et andet indhold");
    return ack(existing.confirmed);
  }
  let review = false;
  let committed = false;
  const session = input.session_id ? await currentSession(tx, id) : undefined;
  const match = session?.id === input.session_id && session.bootId === input.boot_id &&
    session.requestId === input.request_id && session.digest === card && !input.simulated;

  if (input.type === "session_confirmed") {
    const [candidate] = await tx.select().from(cabinetCapture).where(and(
      eq(cabinetCapture.id, input.capture_id), eq(cabinetCapture.sessionId, input.session_id),
    ));
    if (match && candidate?.outcome === input.detail && input.door_closed && session.userId &&
        session.action && session.equipmentId) {
      committed = candidate.outcome === "accepted"
        ? await changeLoan(tx, session.equipmentId, session.userId, session.action, now)
        : true;
      if (committed) await tx.update(cabinetAccess).set({ status: "finished" }).where(eq(cabinetAccess.id, session.id));
    }
    review = !committed || input.detail !== "accepted";
    await audit(tx, id, session?.userId ?? null, `Skabsbekræftelse ${review ? "til afstemning" : "committet"} (${input.event_id})`);
  } else if (match && (input.type === "session_unused" || input.type === "unlock_failed")) {
    await tx.update(cabinetAccess).set({ status: "abandoned" }).where(eq(cabinetAccess.id, session.id));
    await audit(tx, id, session.userId, `Skabssession afsluttet uden udlån (${input.event_id})`);
  }
  if (input.type === "door_opened" || input.type === "recovery_resolved") {
    await tx.update(cabinetControl).set({ recovery: null, recoveryUntil: null }).where(eq(cabinetControl.cabinetId, id));
  }
  await tx.insert(cabinetJournal).values({
    cabinetId: id, eventId: input.event_id, kind: input.type, sessionId: input.session_id, data, fingerprint,
    needsReview: review, confirmed: committed,
  });
  return ack(committed);
}

export async function cabinetControlRequest(db: Database, owner: IngestCabinet, command: CabinetCommand, now = new Date()) {
  const locker = owner.esp32LockerId ?? "01";
  if (command.kind === "journal" ? command.event.locker_id !== locker : command.state.locker_id !== locker ||
    (command.kind === "access" && command.request.locker_id !== locker)) throw new CabinetScopeError();
  return db.transaction(async (tx) => {
    const control = await lockControl(tx, owner.id);
    if (command.kind === "journal") return journal(tx, owner.id, command.event, now);
    const { state } = command;
    if (!await rememberState(tx, control, state, now)) throw new CabinetConflict("Forældet eller modstridende skabstilstand");
    if (command.kind === "access") return authorize(tx, control, command, now);
    if (command.kind === "sync") {
      const queued = control.recovery;
      const send = queued && control.recoveryUntil && control.recoveryUntil > now &&
        state.phase === "recovery" && doorSafe(state) && state.journal_count === 0 &&
        queued.boot_id === state.boot_id && queued.session_id === state.session_id && queued.recovery_id === state.recovery_id;
      let result = null;
      if (state.phase === "awaiting_result" && doorSafe(state)) {
        const session = await currentSession(tx, owner.id);
        if (session?.bootId === state.boot_id && session.id === state.session_id) {
          const [capture] = await tx.select().from(cabinetCapture).where(and(
            eq(cabinetCapture.sessionId, session.id), eq(cabinetCapture.id, state.capture_id),
          ));
          if (capture) result = { ...envelope(state), session_id: session.id, capture_id: capture.id,
            outcome: capture.outcome, candidate_saved: true };
        }
      }
      return { recovery: send ? queued : null, result };
    }
    const session = await cameraSession(tx, owner.id, state);
    if (!session) throw new CabinetConflict("Ingen aktuel billedanmodning");
    if (command.kind === "plan") return { capture_id: state.capture_id, expected: session.action === "loan" ? "tom" : session.cameraLabel };
    if (command.result.capture_id !== state.capture_id || command.result.frame !== `${state.capture_id}.jpg`) throw new CabinetConflict("Forkert billed-ID");
    const [result] = await tx.insert(cabinetCapture).values({
      id: state.capture_id, sessionId: session.id, outcome: command.result.outcome, frame: command.result.frame,
    }).onConflictDoNothing().returning();
    const [saved] = result ? [result] : await tx.select().from(cabinetCapture).where(eq(cabinetCapture.id, state.capture_id));
    if (saved.sessionId !== session.id || saved.outcome !== command.result.outcome || saved.frame !== command.result.frame) {
      throw new CabinetConflict("Billed-ID har allerede et andet resultat");
    }
    return { capture_id: saved.id, outcome: saved.outcome, candidate_saved: true };
  });
}

export async function cabinetReconciliation(db: Database, id: string) {
  const [info] = await db.select({
    name: cabinet.name, equipment: equipment.name, equipmentId: cabinetControl.equipmentId,
    state: cabinetControl.state, seenAt: cabinetControl.seenAt, recoveryUntil: cabinetControl.recoveryUntil,
  }).from(cabinet).leftJoin(cabinetControl, eq(cabinet.id, cabinetControl.cabinetId))
    .leftJoin(equipment, eq(cabinetControl.equipmentId, equipment.id)).where(eq(cabinet.id, id));
  if (!info) return;
  const [entries, borrowers, open, current, latest] = await Promise.all([
    db.select({ id: cabinetJournal.eventId, kind: cabinetJournal.kind, needsReview: cabinetJournal.needsReview,
      sessionId: cabinetJournal.sessionId, createdAt: cabinetJournal.createdAt })
      .from(cabinetJournal).where(eq(cabinetJournal.cabinetId, id))
      .orderBy(desc(cabinetJournal.needsReview), desc(cabinetJournal.createdAt)).limit(40),
    db.select({ id: user.id, name: user.name }).from(user)
      .where(and(eq(user.role, "borrower"), eq(user.active, true))).orderBy(user.name),
    db.select({ id: cabinetAccess.id }).from(cabinetAccess)
      .where(and(eq(cabinetAccess.cabinetId, id), eq(cabinetAccess.status, "open"))).limit(1),
    info.equipmentId ? db.select({ borrower: user.name }).from(loan).innerJoin(user, eq(user.id, loan.userId))
      .where(and(eq(loan.equipmentId, info.equipmentId), eq(loan.status, "active"))) : [],
    db.select({ id: cabinetJournal.eventId }).from(cabinetJournal).where(eq(cabinetJournal.cabinetId, id))
      .orderBy(desc(cabinetJournal.createdAt), desc(cabinetJournal.eventId)).limit(1),
  ]);
  return { ...info, entries, borrowers, open: open[0], current: current[0],
    lastEventId: latest[0]?.id ?? "",
    fresh: Boolean(info.seenAt && Date.now() - info.seenAt.getTime() < stateTtlMs) };
}

export async function reconcileCabinet(db: Database, actor: Actor | null, id: string, input: {
  state: Pick<CabinetWireState, "boot_id" | "recovery_id" | "session_id" | "journal_count">;
  present: boolean; borrowerId?: string; note: string; lastEventId: string;
}, now = new Date()) {
  const admin = authorizeAdmin(actor);
  await db.transaction(async (tx) => {
    const control = await lockControl(tx, id);
    await lockRfidAccounts(tx);
    const [active] = await tx.select({ id: user.id }).from(user).where(and(eq(user.id, admin.id), eq(user.role, "admin"), eq(user.active, true)));
    if (!active) throw new AccessDenied();
    const state = control.state;
    if (!state || !control.seenAt || now.getTime() - control.seenAt.getTime() >= stateTtlMs ||
        !doorSafe(state) || !["recovery", "idle"].includes(state.phase) || state.pending_request_id ||
        state.boot_id !== input.state.boot_id || state.session_id !== input.state.session_id ||
        state.recovery_id !== input.state.recovery_id || state.journal_count !== input.state.journal_count) {
      throw new CabinetConflict("Skabets status har ændret sig. Opdatér siden og kontrollér skabet igen.");
    }
    if (!control.equipmentId) throw new CabinetConflict("Skabet mangler en udstyrstilknytning.");
    const [lastEvent] = await tx.select({ id: cabinetJournal.eventId }).from(cabinetJournal)
      .where(eq(cabinetJournal.cabinetId, id)).orderBy(desc(cabinetJournal.createdAt), desc(cabinetJournal.eventId)).limit(1);
    if ((lastEvent?.id ?? "") !== input.lastEventId) throw new CabinetConflict("Journalen har ændret sig. Kontrollér skabet igen.");
    const open = await currentSession(tx, id);
    const review = await needsReview(tx, id);
    if (state.phase === "idle" && !open && !review) throw new CabinetConflict("Skabet afventer ingen afstemning.");
    // In recovery there may be an unacknowledged historical confirmation at the
    // head of the queue. Only a reviewable head entry may be reconciled before drain.
    if (state.journal_count && !review) throw new CabinetConflict("Vent på journalsynkronisering.");
    await tx.select({ id: equipment.id }).from(equipment).where(eq(equipment.id, control.equipmentId)).for("update");
    const current = await activeLoan(tx, control.equipmentId);
    if (input.present && current && !await changeLoan(tx, control.equipmentId, current.userId, "return", now)) {
      throw new CabinetConflict("Afleveringen kunne ikke afstemmes.");
    }
    if (!input.present && (!current || current.userId !== input.borrowerId)) {
      if (current || !input.borrowerId) throw new CabinetConflict("Vælg låneren, som fysisk har udstyret. Eksisterende udlån kræver samme låner.");
      const [borrower] = await tx.select({ id: user.id }).from(user).where(and(eq(user.id, input.borrowerId), eq(user.active, true), eq(user.role, "borrower")));
      if (!borrower || !await changeLoan(tx, control.equipmentId, borrower.id, "loan", now)) {
        throw new CabinetConflict("Udlånet kunne ikke afstemmes.");
      }
    }
    const reconciled = await tx.update(cabinetJournal).set({ needsReview: false, confirmed: true }).where(and(
      eq(cabinetJournal.cabinetId, id), eq(cabinetJournal.needsReview, true),
    )).returning({ id: cabinetJournal.eventId });
    for (const entry of reconciled) await audit(tx, id, admin.id, `Journal manuelt afstemt (${entry.id})`);
    if (open) await tx.update(cabinetAccess).set({ status: "abandoned" }).where(eq(cabinetAccess.id, open.id));
    const recovery: RecoveryCommand | null = state.phase === "recovery" && state.journal_count === 0 && state.recovery_id
      ? { ...envelope(state), session_id: state.session_id, recovery_id: state.recovery_id, confirmed: true }
      : null;
    await tx.update(cabinetControl).set({ recovery, recoveryUntil: recovery ? new Date(now.getTime() + 60_000) : null })
      .where(eq(cabinetControl.cabinetId, id));
    await audit(tx, id, admin.id, `Fysisk afstemning ${input.present ? "udstyr i skab" : "udstyr hos låner"} (${state.recovery_id || state.boot_id}) – ${input.note}`);
  });
}
