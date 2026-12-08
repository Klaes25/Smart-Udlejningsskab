import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Database } from "../db/client";
import { cabinet, cabinetAccess, trainingPhoto, trainingSession } from "../db/schema";
import { datasetLimit, normalizeJpeg, sha, type adminTrainingAction } from "./training-data";

const captureMs = 30_000;
const previewMs = 60 * 60_000;
const retentionMs = 7 * 24 * 60 * 60_000;
const maxSessions = 2000;
const maxRecords = 3000;
const photo = { id: trainingPhoto.id, status: trainingPhoto.status, capturedAt: trainingPhoto.capturedAt,
  requestedAt: trainingPhoto.requestedAt, expiresAt: trainingPhoto.expiresAt, failure: trainingPhoto.failure };

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export class TrainingConflict extends Error {}
export class TrainingNotFound extends Error {}
export const trainingEnabled = () => process.env.CABINET_TRAINING === "1";

async function serialize(tx: Transaction) {
  // Kun træningsrækker bruger denne lås. Udlån, RFID og almindelig telemetri gør ikke.
  await tx.execute(sql`select pg_advisory_xact_lock(187390741, 881)`);
}

async function sweep(tx: Transaction, now: Date) {
  await tx.update(trainingPhoto).set({ status: "failed", failure: "timeout", jpeg: null, uploadHash: null, capturedAt: null })
    .where(and(inArray(trainingPhoto.status, ["pending", "ready"]), lt(trainingPhoto.expiresAt, now)));
  await tx.delete(trainingPhoto).where(and(inArray(trainingPhoto.status, ["discarded", "failed"]),
    lt(trainingPhoto.requestedAt, new Date(now.getTime() - retentionMs))));
}

async function openOperations(db: Transaction, cabinetId: string) {
  const [open] = await db.select({ id: cabinetAccess.id }).from(cabinetAccess)
    .where(and(eq(cabinetAccess.cabinetId, cabinetId), eq(cabinetAccess.status, "open"))).limit(1);
  return !!open;
}

export async function listTrainingCabinets(db: Database) {
  return db.select({ id: cabinet.id, name: cabinet.name }).from(cabinet)
    .where(and(isNotNull(cabinet.ingestTokenHash), isNotNull(cabinet.slug))).orderBy(asc(cabinet.name));
}

export async function trainingOverview(db: Database, cabinetId: string, now = new Date()) {
  const sessions = await db.select({ id: trainingSession.id, label: trainingSession.label, createdAt: trainingSession.createdAt,
    completedAt: trainingSession.completedAt }).from(trainingSession).where(eq(trainingSession.cabinetId, cabinetId))
    .orderBy(desc(trainingSession.createdAt), desc(trainingSession.id));
  const photos = await db.select({ ...photo, sessionId: trainingPhoto.sessionId }).from(trainingPhoto)
    .where(and(eq(trainingPhoto.cabinetId, cabinetId), ne(trainingPhoto.status, "discarded")))
    .orderBy(desc(trainingPhoto.requestedAt));
  return { sessions, photos: photos.map((p) => ((p.status === "pending" || p.status === "ready") && p.expiresAt <= now)
    ? { ...p, status: "failed" as const, failure: "timeout" as const } : p) };
}

export async function changeTraining(db: Database, actor: string, input: z.infer<typeof adminTrainingAction>, now = new Date()) {
  return db.transaction(async (tx) => {
    await serialize(tx);
    await sweep(tx, now);
    if (input.action === "start") {
      const [configured] = await tx.select({ id: cabinet.id }).from(cabinet).where(and(eq(cabinet.id, input.cabinetId),
        isNotNull(cabinet.ingestTokenHash), isNotNull(cabinet.slug)));
      if (!configured) throw new TrainingNotFound();
      if (await tx.$count(trainingSession) >= maxSessions) throw new TrainingConflict("Der er ikke plads til flere sessioner.");
      const [session] = await tx.insert(trainingSession).values({ cabinetId: input.cabinetId, label: input.label,
        createdBy: actor, createdAt: now }).returning({ id: trainingSession.id });
      return session;
    }
    if (input.action === "save" || input.action === "discard") {
      const [p] = await tx.select({ ...photo, sessionId: trainingPhoto.sessionId }).from(trainingPhoto).where(eq(trainingPhoto.id, input.photoId));
      if (!p) throw new TrainingNotFound();
      if (input.action === "save" && p.status === "saved" || input.action === "discard" && p.status === "discarded") return { id: p.id };
      if (input.action === "save" && p.status !== "ready") throw new TrainingConflict("Billedet er ikke klar til at blive gemt.");
      await tx.update(trainingPhoto).set(input.action === "save" ? { status: "saved" }
        : { status: "discarded", jpeg: null, uploadHash: null, capturedAt: null }).where(eq(trainingPhoto.id, p.id));
      return { id: p.id };
    }
    if (!("sessionId" in input)) throw new TrainingNotFound();
    const [session] = await tx.select().from(trainingSession).where(eq(trainingSession.id, input.sessionId));
    if (!session) throw new TrainingNotFound();
    if (input.action === "removeSession") {
      if (await tx.$count(trainingPhoto, and(eq(trainingPhoto.sessionId, session.id),
        inArray(trainingPhoto.status, ["pending", "ready", "saved"])))) {
        throw new TrainingConflict("Slet eller annullér sessionens billeder først.");
      }
      await tx.delete(trainingSession).where(eq(trainingSession.id, session.id));
      return { id: session.id };
    }
    if (input.action === "complete") {
      if (session.completedAt) return { id: session.id };
      const [unfinished] = await tx.select({ id: trainingPhoto.id }).from(trainingPhoto)
        .where(and(eq(trainingPhoto.sessionId, session.id), inArray(trainingPhoto.status, ["pending", "ready"]))).limit(1);
      if (unfinished) throw new TrainingConflict("Gem eller slet det aktuelle billede først.");
      if (!await tx.$count(trainingPhoto, and(eq(trainingPhoto.sessionId, session.id), eq(trainingPhoto.status, "saved")))) {
        throw new TrainingConflict("Gem mindst ét billede, før sessionen afsluttes.");
      }
      await tx.update(trainingSession).set({ completedAt: now }).where(eq(trainingSession.id, session.id));
      return { id: session.id };
    }
    if (!("photoId" in input)) throw new TrainingNotFound();
    const [existing] = await tx.select({ id: trainingPhoto.id, sessionId: trainingPhoto.sessionId }).from(trainingPhoto)
      .where(eq(trainingPhoto.id, input.photoId));
    if (existing?.sessionId === session.id) return { id: existing.id };
    if (existing || session.completedAt) throw new TrainingConflict("Sessionen er afsluttet, eller optagelsen er allerede brugt.");
    if (await openOperations(tx, session.cabinetId)) throw new TrainingConflict("Skabet er i brug til udlån eller aflevering.");
    if (await tx.$count(trainingPhoto) >= maxRecords) throw new TrainingConflict("Der er ikke plads til flere optagelser.");
    const [inProgress] = await tx.select({ id: trainingPhoto.id }).from(trainingPhoto).where(and(
      eq(trainingPhoto.cabinetId, session.cabinetId), inArray(trainingPhoto.status, ["pending", "ready"]))).limit(1);
    if (inProgress) throw new TrainingConflict("Skabet har allerede en optagelse. Gem eller slet den først.");
    await tx.insert(trainingPhoto).values({ id: input.photoId, sessionId: session.id, cabinetId: session.cabinetId,
      status: "pending", requestedAt: now, expiresAt: new Date(now.getTime() + captureMs) });
    return { id: input.photoId };
  });
}

export async function nextTrainingJob(db: Database, cabinetId: string, now = new Date()) {
  const [job] = await db.select({ id: trainingPhoto.id, expiresAt: trainingPhoto.expiresAt }).from(trainingPhoto)
    .where(and(eq(trainingPhoto.cabinetId, cabinetId), eq(trainingPhoto.status, "pending"), gt(trainingPhoto.expiresAt, now),
      sql`not exists (select 1 from ${cabinetAccess} where ${cabinetAccess.cabinetId} = ${cabinetId} and ${cabinetAccess.status} = 'open')`))
    .limit(1);
  return job;
}

export type PiCapture = { bytes: Uint8Array; capturedAt: Date } | { error: "busy" | "camera" };

export async function receiveTrainingPhoto(db: Database, cabinetId: string, id: string, input: PiCapture, at?: Date) {
  const same = and(eq(trainingPhoto.id, id), eq(trainingPhoto.cabinetId, cabinetId));
  const [initial] = await db.select({ status: trainingPhoto.status }).from(trainingPhoto).where(same);
  if (!initial) throw new TrainingNotFound();
  const hash = "bytes" in input ? sha(input.bytes) : null;
  let normalized: Buffer | null = null;
  let failure: "busy" | "camera" | "invalid" | "storage" | null = "error" in input ? input.error : null;
  // No image decoding for already completed or cross-cabinet requests.
  if ("bytes" in input && initial.status === "pending") {
    try { normalized = await normalizeJpeg(input.bytes); }
    catch { failure = "invalid"; }
  }
  return db.transaction(async (tx) => {
    await serialize(tx);
    const [current] = await tx.select({ ...photo, uploadHash: trainingPhoto.uploadHash }).from(trainingPhoto).where(same);
    if (!current) throw new TrainingNotFound();
    if ((current.status === "ready" || current.status === "saved") && hash && current.uploadHash === hash) return "duplicate";
    if (current.status === "failed" && "error" in input && current.failure === input.error) return "duplicate";
    const now = at ?? new Date();
    if (current.status !== "pending" || current.expiresAt <= now) throw new TrainingConflict("Optagelsen er ikke længere aktiv.");
    if (await openOperations(tx, cabinetId)) failure = "busy";
    await sweep(tx, now);
    if ("capturedAt" in input && (input.capturedAt.getTime() < current.requestedAt.getTime() - 5000 ||
        input.capturedAt.getTime() > now.getTime() + 5000)) failure = "invalid";
    if (normalized && !failure) {
      const [used] = await tx.select({ bytes: sql<number>`coalesce(sum(octet_length(${trainingPhoto.jpeg})), 0)`.mapWith(Number) }).from(trainingPhoto);
      if (used.bytes + normalized.length > datasetLimit) failure = "storage";
    }
    if (failure || !normalized || !("capturedAt" in input)) {
      await tx.update(trainingPhoto).set({ status: "failed", failure: failure ?? "invalid" }).where(same);
      return failure ?? "invalid";
    }
    await tx.update(trainingPhoto).set({ status: "ready", jpeg: normalized, uploadHash: hash,
      capturedAt: input.capturedAt, expiresAt: new Date(now.getTime() + previewMs) }).where(same);
    return "ready";
  });
}

export async function getTrainingImage(db: Database, id: string, now = new Date()) {
  const [row] = await db.select({ jpeg: trainingPhoto.jpeg }).from(trainingPhoto).where(and(eq(trainingPhoto.id, id),
    sql`(${trainingPhoto.status} = 'saved' or (${trainingPhoto.status} = 'ready' and ${trainingPhoto.expiresAt} > ${now.toISOString()}))`));
  return row?.jpeg;
}

export function datasetRows(db: Database, cabinetId: string) {
  return db.select({ id: trainingPhoto.id, sessionId: trainingPhoto.sessionId, label: trainingSession.label,
    capturedAt: trainingPhoto.capturedAt, jpeg: trainingPhoto.jpeg }).from(trainingPhoto)
    .innerJoin(trainingSession, eq(trainingPhoto.sessionId, trainingSession.id))
    .where(and(eq(trainingSession.cabinetId, cabinetId), eq(trainingPhoto.cabinetId, cabinetId),
      eq(trainingPhoto.status, "saved"), isNotNull(trainingSession.completedAt), isNull(trainingPhoto.failure)));
}
