import { and, desc, eq, gt, lte, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { event, rfidJob, rfidReceipt, rfidStation, rfidTag, user } from "../db/schema.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import { digestUid, stationTokenHash, type StationScan } from "./rfid-protocol.ts";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ReceiptStatus = typeof rfidReceipt.$inferSelect.status;
const nowInDatabase = sql`clock_timestamp()`;

export class RfidConflict extends Error {}

// Seriel adgang til konti og stationsregistrering sikrer konsistens med deaktivering.
export const lockRfidAccounts = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(180309471)`);

async function activeAdmin(tx: Tx, actor: Actor | null) {
  const admin = authorizeAdmin(actor);
  const [row] = await tx.select({ id: user.id }).from(user)
    .where(and(eq(user.id, admin.id), eq(user.role, "admin"), eq(user.active, true)));
  if (!row) throw new AccessDenied();
  return admin;
}

export async function findRfidStation(db: Database | Tx, token: string) {
  const [station] = await db.select({ id: rfidStation.id }).from(rfidStation)
    .where(eq(rfidStation.tokenHash, stationTokenHash(token)));
  return station?.id;
}

export async function rfidDashboard(db: Database, userId: string) {
  const [stations, [job], tags] = await Promise.all([
    db.select({ id: rfidStation.id }).from(rfidStation)
      .where(sql`${rfidStation.tokenHash} is not null`).orderBy(rfidStation.id),
    db.select({ id: rfidJob.id, stationId: rfidJob.stationId, state: rfidJob.state,
      live: sql<boolean>`${rfidJob.expiresAt} > clock_timestamp()` })
      .from(rfidJob).where(eq(rfidJob.userId, userId)).orderBy(desc(rfidJob.createdAt)).limit(1),
    db.select({ id: rfidTag.id, state: rfidTag.state, createdAt: rfidTag.createdAt }).from(rfidTag)
      .where(eq(rfidTag.userId, userId)).orderBy(desc(rfidTag.createdAt)).limit(25),
  ]);
  return { stations, job, tags };
}

export async function startRfidJob(db: Database, actor: Actor | null, borrowerId: string, stationId: string) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const administrator = await activeAdmin(tx, actor);
    const [borrower] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, borrowerId), eq(user.role, "borrower"), eq(user.active, true)));
    if (!borrower) throw new RfidConflict("Vælg en aktiv låner.");
    const [station] = await tx.select({ id: rfidStation.id }).from(rfidStation)
      .where(and(eq(rfidStation.id, stationId), sql`${rfidStation.tokenHash} is not null`));
    if (!station) throw new RfidConflict("Stationen er ikke konfigureret.");
    const [tag] = await tx.select({ id: rfidTag.id }).from(rfidTag)
      .where(and(eq(rfidTag.userId, borrowerId), ne(rfidTag.state, "revoked")));
    if (tag) throw new RfidConflict("Låneren har allerede en registreret brik.");
    await tx.update(rfidJob).set({ state: "expired" }).where(and(eq(rfidJob.state, "pending"), lte(rfidJob.expiresAt, nowInDatabase)));
    const [pending] = await tx.select({ id: rfidJob.id }).from(rfidJob).where(and(eq(rfidJob.state, "pending"),
      sql`(${rfidJob.userId} = ${borrowerId} or ${rfidJob.stationId} = ${stationId})`));
    if (pending) throw new RfidConflict("Stationen eller låneren har allerede en registrering i gang.");
    // Sekundopløsning svarer til ESP32'ens Unix-ur.
    const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    const expiresAt = new Date(createdAt.getTime() + 60_000);
    await tx.execute(sql`
      insert into rfid_jobs (station_id, user_id, admin_id, created_at, expires_at)
      values (${stationId}, ${borrowerId}, ${administrator.id}, ${createdAt.toISOString()}, ${expiresAt.toISOString()})
    `);
  });
}

export async function cancelRfidJob(db: Database, actor: Actor | null, borrowerId: string, jobId: string) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    await activeAdmin(tx, actor);
    await tx.update(rfidJob).set({ state: "cancelled" })
      .where(and(eq(rfidJob.id, jobId), eq(rfidJob.userId, borrowerId), eq(rfidJob.state, "pending")));
  });
}

export async function setRfidTagState(
  db: Database, actor: Actor | null, borrowerId: string, tagId: string, state: typeof rfidTag.$inferSelect.state,
) {
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const admin = await activeAdmin(tx, actor);
    const [tag] = await tx.select({ id: rfidTag.id, state: rfidTag.state }).from(rfidTag)
      .where(and(eq(rfidTag.id, tagId), eq(rfidTag.userId, borrowerId)));
    if (!tag) throw new RfidConflict("Brikken findes ikke på denne låner.");
    if (tag.state === state) return;
    if (state === "active") {
      const [borrower] = await tx.select({ id: user.id }).from(user)
        .where(and(eq(user.id, borrowerId), eq(user.role, "borrower"), eq(user.active, true)));
      const [current] = await tx.select({ id: rfidTag.id }).from(rfidTag).where(and(
        eq(rfidTag.userId, borrowerId), ne(rfidTag.id, tagId), ne(rfidTag.state, "revoked")));
      if (!borrower || current) throw new RfidConflict("Aktivering kræver en aktiv låner uden anden registreret brik.");
    }
    if (tag.state === "revoked" && state !== "active") throw new RfidConflict("Brikken er allerede tilbagekaldt.");
    await tx.update(rfidTag).set({ state }).where(eq(rfidTag.id, tagId));
    const descriptions = { active: "RFID-brik genaktiveret", quarantined: "RFID-brik sat i karantæne", revoked: "RFID-brik tilbagekaldt" };
    await tx.insert(event).values({ type: "user_updated", objectId: borrowerId, userId: admin.id, description: descriptions[state] });
  });
}

export async function pendingRfidJob(db: Database, stationId: string) {
  const [job] = await db.select({ id: rfidJob.id, expiresAt: rfidJob.expiresAt }).from(rfidJob)
    .innerJoin(user, eq(user.id, rfidJob.userId)).where(and(
      eq(rfidJob.stationId, stationId), eq(rfidJob.state, "pending"), gt(rfidJob.expiresAt, nowInDatabase),
      eq(user.role, "borrower"), eq(user.active, true),
    ));
  return job && {
    status: "pending", station_id: stationId, session_id: job.id,
    user_label: "Låner", expires_at: Math.floor(job.expiresAt.getTime() / 1000),
  };
}

export async function receiveRfidScan(db: Database, token: string, scan: StationScan, uidKey: string) {
  const uidDigest = digestUid(scan.uid, uidKey);
  return db.transaction(async (tx): Promise<{ status: 401 | 403 | 409 } | { status: number; body: object }> => {
    await lockRfidAccounts(tx);
    const stationId = await findRfidStation(tx, token);
    if (!stationId) return { status: 401 };
    if (stationId !== scan.station_id) return { status: 403 };
    const [job] = await tx.select({
      id: rfidJob.id, adminId: rfidJob.adminId, stationId: rfidJob.stationId, userId: rfidJob.userId, state: rfidJob.state,
      live: sql<boolean>`${rfidJob.expiresAt} > clock_timestamp()`, active: user.active, role: user.role,
    }).from(rfidJob).innerJoin(user, eq(user.id, rfidJob.userId)).where(eq(rfidJob.id, scan.session_id));
    if (!job || job.stationId !== stationId) return { status: 403 };
    const identity = { station_id: stationId, session_id: job.id, scan_id: scan.scan_id, uid: scan.uid };
    const response = (status: ReceiptStatus) => status === "200"
      ? { status: 200, body: { ...identity, status: "linked" } }
      : { status: Number(status), body: { ...identity, status: "rejected", final: true } };
    const [previous] = await tx.select().from(rfidReceipt).where(eq(rfidReceipt.scanId, scan.scan_id));
    if (previous) {
      return previous.jobId === job.id && previous.uidDigest === uidDigest ? response(previous.status) : { status: 409 };
    }
    const [settled] = await tx.select({ scanId: rfidReceipt.scanId }).from(rfidReceipt)
      .where(eq(rfidReceipt.jobId, job.id));
    if (settled) return response("409");
    let status: ReceiptStatus = "410";
    if (job.state === "pending" && job.live && job.active && job.role === "borrower") {
      // En eksisterende UID, herunder en tombstone, kan aldrig overtages af en ny scanning.
      const [tag] = await tx.execute<{ id: string }>(sql`
        insert into rfid_tags (digest, user_id) values (${uidDigest}, ${job.userId})
        on conflict do nothing returning id
      `);
      status = tag ? "200" : "409";
      await tx.update(rfidJob).set({ state: tag ? "linked" : "rejected" }).where(eq(rfidJob.id, job.id));
      if (tag) await tx.insert(event).values({
        type: "user_updated", objectId: job.userId, userId: job.adminId, description: "RFID-brik tilknyttet via station",
      });
    } else if (job.state === "pending") {
      await tx.update(rfidJob).set({ state: job.live ? "cancelled" : "expired" }).where(eq(rfidJob.id, job.id));
    }
    await tx.insert(rfidReceipt).values({ scanId: scan.scan_id, jobId: job.id, uidDigest, status });
    return response(status);
  });
}
