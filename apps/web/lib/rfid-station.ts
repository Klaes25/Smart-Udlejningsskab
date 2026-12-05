import { and, desc, eq, gt, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { event, rfidJob, rfidReceipt, rfidStation, rfidTag, rfidUidConfig, user } from "../db/schema.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import { digestUid, rfidUidKey, stationTokenHash, storedJobIdInput, uidKeyFingerprint, type StationScan } from "./rfid-protocol.ts";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Receipt = Pick<typeof rfidReceipt.$inferSelect, "status" | "reason">;
type Rejection = NonNullable<Receipt["reason"]>;
type ScanResult = { status: 401 | 403 | 409 } | { status: 200 | 409 | 410; body: object };
const nowInDatabase = sql`clock_timestamp()`;

export class RfidConflict extends Error {}

export function rfidTestModeEnabled() {
  return process.env.RFID_TEST_MODE === "true";
}

// The account and RFID mutations share a transaction lock with administrator bootstrap.
export const lockRfidAccounts = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(180309471)`);

async function activeAdmin(tx: Tx, actor: Actor | null) {
  const admin = authorizeAdmin(actor);
  const [row] = await tx.select({ id: user.id }).from(user)
    .where(and(eq(user.id, admin.id), eq(user.role, "admin"), eq(user.active, true)));
  if (!row) throw new AccessDenied();
  return admin;
}

export async function verifyUidKey(tx: Tx, key: string, pin = false) {
  const fingerprint = uidKeyFingerprint(key);
  const [row] = await tx.select({ fingerprint: rfidUidConfig.fingerprint }).from(rfidUidConfig);
  if (row && row.fingerprint !== fingerprint) throw new Error("RFID UID-nøglen matcher ikke databasen.");
  if (!row && pin) {
    await tx.execute(sql`insert into rfid_uid_config (fingerprint) values (${fingerprint})`);
  }
}

export async function findRfidStation(db: Database | Tx, token: string) {
  const [station] = await db.select({ id: rfidStation.id }).from(rfidStation)
    .where(eq(rfidStation.tokenHash, stationTokenHash(token)));
  return station?.id;
}

export async function rfidDashboard(db: Database, userId: string) {
  const [stations, [job], tags] = await Promise.all([
    db.select({ id: rfidStation.id }).from(rfidStation).where(isNotNull(rfidStation.tokenHash)).orderBy(rfidStation.id),
    db.select({
      id: rfidJob.id, stationId: rfidJob.stationId, state: rfidJob.state,
      remainingSeconds: sql<number>`greatest(0, ceil(extract(epoch from (${rfidJob.expiresAt} - statement_timestamp()))))`
        .mapWith(Number),
      rejection: sql<Rejection | null>`(
        select reason from rfid_receipts where job_id = ${rfidJob.id} and reason in ('card_unavailable', 'user_has_card')
        order by created_at desc limit 1
      )`,
    }).from(rfidJob).where(eq(rfidJob.userId, userId)).orderBy(desc(rfidJob.createdAt), desc(rfidJob.id)).limit(1),
    db.select({ id: rfidTag.id, state: rfidTag.state, createdAt: rfidTag.createdAt, releasedAt: rfidTag.releasedAt })
      .from(rfidTag).where(eq(rfidTag.userId, userId))
      .orderBy(sql`(${rfidTag.state} <> 'revoked') desc`, desc(rfidTag.createdAt), desc(rfidTag.id)).limit(25),
  ]);
  return { stations, job, tags };
}

export async function startRfidJob(db: Database, actor: Actor | null, borrowerId: string, stationId: string, uidKey: string) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const administrator = await activeAdmin(tx, actor);
    const [borrower] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, borrowerId), eq(user.role, "borrower"), eq(user.active, true)));
    if (!borrower) throw new RfidConflict("Vælg en aktiv låner.");
    const [station] = await tx.select({ id: rfidStation.id }).from(rfidStation)
      .where(and(eq(rfidStation.id, stationId), isNotNull(rfidStation.tokenHash)));
    if (!station) throw new RfidConflict("Stationen er ikke konfigureret.");
    if (await hasCurrentTag(tx, borrowerId)) throw new RfidConflict("Låneren har allerede en registreret brik.");
    await verifyUidKey(tx, uidKey);

    const scope = or(eq(rfidJob.userId, borrowerId), eq(rfidJob.stationId, stationId));
    await tx.update(rfidJob).set({ state: "expired" })
      .where(and(scope, eq(rfidJob.state, "pending"), lte(rfidJob.expiresAt, nowInDatabase)));
    const [pending] = await tx.select({ id: rfidJob.id }).from(rfidJob)
      .where(and(scope, eq(rfidJob.state, "pending"))).limit(1);
    if (pending) throw new RfidConflict("Stationen eller låneren har allerede en registrering i gang.");
    // Keep creation ordering at full precision. Only the expiry is rounded for the firmware clock.
    const [job] = await tx.execute<{ id: string }>(sql`
      insert into rfid_jobs (station_id, user_id, admin_id, created_at, expires_at)
      select ${stationId}, ${borrowerId}, ${administrator.id}, moment, date_trunc('second', moment) + interval '60 seconds'
      from (select clock_timestamp() as moment) as clock
      returning id
    `);
    await tx.insert(event).values({
      type: "rfid_enrollment", objectId: borrowerId, userId: administrator.id,
      description: `RFID-registrering startet (${stationId}, ${job.id})`,
    });
  });
}

export async function cancelRfidJob(db: Database, actor: Actor | null, borrowerId: string, jobId: string) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const admin = await activeAdmin(tx, actor);
    const [cancelled] = await tx.update(rfidJob).set({ state: "cancelled" })
      .where(and(eq(rfidJob.id, jobId), eq(rfidJob.userId, borrowerId),
        eq(rfidJob.state, "pending"), gt(rfidJob.expiresAt, nowInDatabase)))
      .returning({ id: rfidJob.id, stationId: rfidJob.stationId });
    if (!cancelled) throw new RfidConflict("Registreringen afventer ikke længere scanning.");
    await tx.insert(event).values({
      type: "rfid_enrollment", objectId: borrowerId, userId: admin.id,
      description: `RFID-registrering annulleret (${cancelled.stationId}, ${jobId})`,
    });
  });
}

export async function setRfidTagState(
  db: Database, actor: Actor | null, borrowerId: string, tagId: string, state: "quarantined" | "revoked",
) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const admin = await activeAdmin(tx, actor);
    const [tag] = await tx.select({ id: rfidTag.id, state: rfidTag.state }).from(rfidTag)
      .where(and(eq(rfidTag.id, tagId), eq(rfidTag.userId, borrowerId)));
    if (!tag) throw new RfidConflict("Brikken findes ikke på denne låner.");
    if (tag.state === state) return;
    if (tag.state === "revoked") throw new RfidConflict("Brikken er allerede tilbagekaldt.");
    await tx.update(rfidTag).set({ state }).where(eq(rfidTag.id, tagId));
    await tx.insert(event).values({
      type: "rfid_card_state", objectId: borrowerId, userId: admin.id,
      description: `${state === "quarantined" ? "RFID-brik sat i karantæne" : "RFID-brik tilbagekaldt"} (${tagId})`,
    });
  });
}

export async function testRfidTag(
  db: Database, actor: Actor | null, borrowerId: string, tagId: string, intent: "reactivate" | "release",
) {
  const admin = authorizeAdmin(actor);
  if (!rfidTestModeEnabled()) throw new RfidConflict("RFID-testtilstand er slået fra.");
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('skab.rfid_test_mode', 'true', true)`);
    const [result] = await tx.execute<{ outcome: "ok" | "denied" | "unavailable" | "blocked" }>(sql`
      select public.transition_rfid_test_card(${admin.id}::uuid, ${borrowerId}::uuid, ${tagId}::uuid, ${intent}) as outcome
    `);
    if (result.outcome === "denied") throw new AccessDenied();
    if (result.outcome === "blocked") throw new RfidConflict("Låneren skal være aktiv og uden en anden registreret brik.");
    if (result.outcome !== "ok") throw new RfidConflict("Brikken skal være tilbagekaldt og fortsat reserveret til låneren.");
  });
}

export async function pollRfidJob(db: Database, token: string, stationId: string) {
  const pending = db.select({ id: rfidJob.id, expiresAt: rfidJob.expiresAt, stationId: rfidJob.stationId }).from(rfidJob)
    .innerJoin(user, eq(user.id, rfidJob.userId)).where(and(
      eq(rfidJob.stationId, stationId), eq(rfidJob.state, "pending"), gt(rfidJob.expiresAt, nowInDatabase),
      eq(user.role, "borrower"), eq(user.active, true),
    )).as("pending");
  const [station] = await db.select({ id: rfidStation.id, jobId: pending.id, expiresAt: pending.expiresAt })
    .from(rfidStation).leftJoin(pending, eq(pending.stationId, rfidStation.id))
    .where(eq(rfidStation.tokenHash, stationTokenHash(token)));
  if (!station) return { status: 401 } as const;
  if (station.id !== stationId) return { status: 403 } as const;
  if (!station.jobId || !station.expiresAt) return { status: 204 } as const;
  return { status: 200, body: {
    status: "pending", station_id: stationId, session_id: station.jobId,
    user_label: "Valgt bruger", expires_at: Math.floor(station.expiresAt.getTime() / 1000),
  } } as const;
}

async function hasCurrentTag(tx: Tx, userId: string) {
  const [tag] = await tx.select({ id: rfidTag.id }).from(rfidTag)
    .where(and(eq(rfidTag.userId, userId), ne(rfidTag.state, "revoked"))).limit(1);
  return Boolean(tag);
}

function scanResponse(scan: StationScan, receipt: Receipt): ScanResult {
  return receipt.status === "200"
    ? { status: 200, body: { ...scan, status: "linked" } }
    : { status: receipt.status === "409" ? 409 : 410,
        body: { ...scan, status: "rejected", final: true, reason: receipt.reason } };
}

export async function receiveRfidScan(db: Database, token: string, scan: StationScan, uidKey?: string): Promise<ScanResult> {
  return db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const stationId = await findRfidStation(tx, token);
    if (!stationId) return { status: 401 };
    if (stationId !== scan.station_id) return { status: 403 };

    const [previous] = await tx.select({
      jobId: rfidReceipt.jobId, stationId: rfidJob.stationId, uidDigest: rfidReceipt.uidDigest,
      status: rfidReceipt.status, reason: rfidReceipt.reason,
    }).from(rfidReceipt).innerJoin(rfidJob, eq(rfidReceipt.jobId, rfidJob.id))
      .where(eq(rfidReceipt.scanId, scan.scan_id));
    if (previous) {
      // A scan ID from another station grants no information about that station's job.
      if (previous.stationId !== stationId) return { status: 403 };
      const key = uidKey ?? rfidUidKey();
      await verifyUidKey(tx, key);
      return previous.jobId === scan.session_id && previous.uidDigest === digestUid(scan.uid, key)
        ? scanResponse(scan, previous) : { status: 409 };
    }

    // Firmware accepts opaque identifiers. This backend issues canonical UUIDs.
    if (!storedJobIdInput.safeParse(scan.session_id).success) return { status: 403 };
    const [job] = await tx.select({
      id: rfidJob.id, adminId: rfidJob.adminId, userId: rfidJob.userId, state: rfidJob.state,
      live: sql<boolean>`${rfidJob.expiresAt} > clock_timestamp()`, active: user.active, role: user.role,
    }).from(rfidJob).innerJoin(user, eq(user.id, rfidJob.userId))
      .where(and(eq(rfidJob.id, scan.session_id), eq(rfidJob.stationId, stationId)));
    if (!job) return { status: 403 };
    const key = uidKey ?? rfidUidKey();
    await verifyUidKey(tx, key, true);
    const uidDigest = digestUid(scan.uid, key);

    let reason: Rejection | null = null;
    if (job.state === "completed") reason = "session_completed";
    else if (!job.active || job.role !== "borrower") reason = "user_inactive";
    else if (job.state === "cancelled") reason = "session_cancelled";
    else if (!job.live || job.state === "expired") reason = "session_expired";
    else if (await hasCurrentTag(tx, job.userId)) reason = "user_has_card";
    else {
      const [tag] = await tx.execute<{ id: string }>(sql`
        insert into rfid_tags (digest, user_id) values (${uidDigest}, ${job.userId})
        on conflict do nothing returning id
      `);
      if (!tag) reason = "card_unavailable";
    }

    if (job.state === "pending") {
      const state = reason === null ? "completed" : job.live ? "cancelled" : "expired";
      await tx.update(rfidJob).set({ state }).where(eq(rfidJob.id, job.id));
    }
    const status = reason === null ? "200"
      : reason === "session_completed" || reason === "card_unavailable" || reason === "user_has_card" ? "409" : "410";
    const receipt = { scanId: scan.scan_id, jobId: job.id, uidDigest, status, reason } satisfies typeof rfidReceipt.$inferInsert;
    await tx.execute(sql`
      insert into rfid_receipts (scan_id, job_id, uid_digest, status, reason)
      values (${receipt.scanId}, ${receipt.jobId}, ${receipt.uidDigest}, ${receipt.status}, ${receipt.reason})
    `);
    await tx.insert(event).values({
      type: "rfid_enrollment", objectId: job.userId, userId: job.adminId,
      description: `${reason ? `RFID-scanning afvist: ${reason}` : "RFID-brik tilknyttet via station"} (${stationId}, ${job.id}, ${scan.scan_id})`,
    });
    return scanResponse(scan, receipt);
  });
}
