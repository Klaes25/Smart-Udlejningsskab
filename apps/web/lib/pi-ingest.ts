import { createHash } from "node:crypto";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { cabinet, cabinetObservation, observationTopics } from "../db/schema.ts";
import { latestClimate, lockClimate, updateClimateAlerts } from "./cabinet-climate.ts";
import { climateRetentionMs } from "./climate.ts";
import { esp32Telemetry } from "./esp32-mqtt.ts";

// Modtagelse af observationer fra Pi-tjenesten (services/local-api). Alt fra Pi'en er utroværdigt
// og valideres her, selv om Pi'en allerede har valideret MQTT-beskederne.

export const maxEvents = 50;
export const maxBodyBytes = 384 * 1024;
const maxDataBytes = 4096;
const maxClockSkewMs = 5 * 60 * 1000;

const slug = z.string().regex(/^[a-z0-9_]{1,32}$/);
const mqttId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
// Pi'en sender UUID med små bogstaver. Kvitteringen gentager præcis den sendte tekst.
const eventId = z.uuid().regex(/^[0-9a-f-]+$/);
const connection = z.strictObject({ status: z.enum(["online", "offline"]) });

// Spejler services/local-api/local_api/beskeder.py og docs/MQTT.md.
const dataByTopic = {
  ...esp32Telemetry,
  "laage/status": z.strictObject({ lukket: z.boolean() }),
  "laas/status": z.strictObject({ laast: z.boolean() }),
  "arduino/forbindelse": connection,
  "pi/forbindelse": connection,
  "pi/heartbeat": z.strictObject({}),
  "kamera/resultat": z.looseObject({
    anmodning_id: mqttId,
    status: z.enum(["GODKENDT", "AFVENTER_KONTROL", "AFVENTER_LAAGE", "FEJL"]),
    event_id: mqttId.nullish(),
    sikkerhed: z.number().min(0).max(1).nullish(),
  }),
} satisfies Record<(typeof observationTopics.enumValues)[number], z.ZodType>;

const batchInput = z.object({ skab: slug, haendelser: z.array(z.unknown()).min(1).max(maxEvents) });
const eventInput = z.object({
  haendelse_uuid: eventId,
  skab: slug,
  emne: z.enum(observationTopics.enumValues),
  data: z.record(z.string(), z.unknown()),
  modtaget_utc: z.iso.datetime({ offset: true }),
});

export interface IngestCabinet { id: string; slug: string; esp32LockerId?: string }
export interface Receipt {
  modtaget: string[];
  afvist: { haendelse_uuid: string; aarsag: string }[];
}
export type IngestResult = { kind: "invalid" } | { kind: "wrong-cabinet" } | { kind: "ok"; receipt: Receipt };

type Observation = Omit<typeof cabinetObservation.$inferInsert, "observedAt"> & { id: string; observedAt: SQL };
type Checked = { ok: true; value: Observation } | { ok: false; id: string | null; reason: string };

export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** Tokenet fra `Authorization: Bearer <token>`, eller null ved manglende eller forkert format. */
export function bearerToken(header: string | null): string | null {
  return /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header ?? "")?.[1] ?? null;
}

export async function findCabinetByToken(db: Database, token: string): Promise<IngestCabinet | null> {
  const [found] = await db.select({ id: cabinet.id, slug: cabinet.slug, esp32LockerId: cabinet.esp32LockerId }).from(cabinet)
    .where(eq(cabinet.ingestTokenHash, hashToken(token))).limit(1);
  return found?.slug ? { id: found.id, slug: found.slug, esp32LockerId: found.esp32LockerId } : null;
}

export function checkEvent(raw: unknown, owner: IngestCabinet, now: Date): Checked {
  const parsed = eventInput.safeParse(raw);
  if (!parsed.success) {
    // Pi'en ignorerer ukendte id'er i kvitteringen, så et læsbart id kan afvises uden risiko.
    const sent = typeof raw === "object" && raw && "haendelse_uuid" in raw ? raw.haendelse_uuid : null;
    return { ok: false, id: typeof sent === "string" && sent.length <= 64 ? sent : null, reason: "Ugyldigt format" };
  }
  const event = parsed.data;
  const observationId = event.haendelse_uuid;
  if (event.skab !== owner.slug) return { ok: false, id: observationId, reason: "Forkert skab" };
  if (!dataByTopic[event.emne].safeParse(event.data).success) return { ok: false, id: observationId, reason: "Ugyldige data for emnet" };
  if (Buffer.byteLength(JSON.stringify(event.data)) > maxDataBytes) return { ok: false, id: observationId, reason: "Data er for store" };
  if (Date.parse(event.modtaget_utc) > now.getTime() + maxClockSkewMs) return { ok: false, id: observationId, reason: "Tidspunktet ligger i fremtiden" };
  const receivedMs = Date.parse(event.modtaget_utc);
  const sample = event.emne === "climate" ? esp32Telemetry.climate.parse(event.data) : null;
  if ((sample || event.emne === "status" || event.emne === "state")
      && event.data.locker_id !== (owner.esp32LockerId ?? "01")) {
    return { ok: false, id: observationId, reason: "Forkert ESP32-id" };
  }
  const sampleMs = sample?.sample_unix_s === undefined ? receivedMs : sample.sample_unix_s * 1000;
  if (sample && (sampleMs < now.getTime() - climateRetentionMs || Math.abs(sampleMs - receivedMs) > 60_000
      || sampleMs > now.getTime() + 30_000)) {
    return { ok: false, id: observationId, reason: "Ugyldig eller udløbet måletid" };
  }
  if (event.emne === "pi/heartbeat" && Math.abs(receivedMs - now.getTime()) > 60_000) {
    return { ok: false, id: observationId, reason: "Heartbeat er udløbet" };
  }
  // PostgreSQL fortolker selve teksten, så Pi'ens mikrosekunder bevares (Date har kun millisekunder).
  const timestamp = event.emne === "pi/heartbeat" && receivedMs > now.getTime() ? now.toISOString()
    : sample?.sample_unix_s === undefined ? event.modtaget_utc : new Date(sampleMs).toISOString();
  const observedAt = sql`${timestamp}::timestamptz`;
  return { ok: true, value: { id: observationId, cabinetId: owner.id, topic: event.emne, data: event.data, observedAt } };
}

/**
 * Gem en portion atomisk og byg kvitteringen. En hændelse, der allerede er gemt for samme skab,
 * kvitteres igen, så Pi'en kan gensende efter en tabt kvittering.
 */
export async function receiveObservations(db: Database, owner: IngestCabinet, raw: unknown, now = new Date()): Promise<IngestResult> {
  const batch = batchInput.safeParse(raw);
  if (!batch.success) return { kind: "invalid" };
  if (batch.data.skab !== owner.slug) return { kind: "wrong-cabinet" };

  const accepted = new Map<string, Observation>();
  const rejected = new Map<string, string>();
  for (const item of batch.data.haendelser) {
    const checked = checkEvent(item, owner, now);
    if (checked.ok) {
      if (!accepted.has(checked.value.id)) accepted.set(checked.value.id, checked.value);
    }
    else if (checked.id && !accepted.has(checked.id)) rejected.set(checked.id, checked.reason);
  }
  for (const id of accepted.keys()) rejected.delete(id);

  const stored = new Set<string>();
  if (accepted.size) {
    const values = [...accepted.values()];
    await db.transaction(async (tx) => {
      const climate = values.some((value) => value.topic === "climate") ? await lockClimate(tx, owner.id) : null;
      const priorClimate = climate ? await latestClimate(tx, owner.id) : undefined;
      const inserted = await tx.insert(cabinetObservation).values(values).onConflictDoNothing()
        .returning({ id: cabinetObservation.id, topic: cabinetObservation.topic });
      const ids = values.map((value) => value.id);
      const existing = await tx.select({ id: cabinetObservation.id }).from(cabinetObservation)
        .where(and(eq(cabinetObservation.cabinetId, owner.id), inArray(cabinetObservation.id, ids)));
      for (const row of existing) stored.add(row.id);
      const climateIds = inserted.filter((row) => row.topic === "climate").map((row) => row.id);
      if (climate && climateIds.length) {
        // Match the dashboard's order in PostgreSQL, including microseconds and equal sample times.
        const afterPrevious = priorClimate && sql`
          (observed_at, received_at, id) > (
            select observed_at, received_at, id from ${cabinetObservation} where id = ${priorClimate.id}
          )
        `;
        const readings = await tx.select({ data: cabinetObservation.data, observedAt: cabinetObservation.observedAt })
          .from(cabinetObservation).where(and(inArray(cabinetObservation.id, climateIds), afterPrevious))
          .orderBy(asc(cabinetObservation.observedAt), asc(cabinetObservation.receivedAt), asc(cabinetObservation.id));
        await updateClimateAlerts(tx, climate, readings, now);
      }
      const sensorIds = inserted.filter((row) => row.topic !== "pi/heartbeat").map((row) => row.id);
      if (sensorIds.length) {
        const latest = tx.select({ at: sql`max(${cabinetObservation.observedAt})` }).from(cabinetObservation)
          .where(inArray(cabinetObservation.id, sensorIds));
        await tx.update(cabinet)
          .set({ lastObservedAt: sql`greatest(${cabinet.lastObservedAt}, (${latest}))` })
          .where(eq(cabinet.id, owner.id));
      }
    });
  }
  for (const id of accepted.keys()) {
    if (!stored.has(id)) rejected.set(id, "Hændelses-id er brugt af et andet skab");
  }
  return {
    kind: "ok",
    receipt: {
      modtaget: [...accepted.keys()].filter((id) => stored.has(id)),
      afvist: [...rejected].map(([id, reason]) => ({ haendelse_uuid: id, aarsag: reason })),
    },
  };
}
