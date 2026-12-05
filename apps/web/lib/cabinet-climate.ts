import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { cabinet, cabinetObservation, event, user } from "../db/schema.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import { alertLabels, climateFreshMs, climateLimits, defaultClimateLimits, evaluateClimate, normalClimate } from "./climate.ts";
import { esp32Telemetry } from "./esp32-mqtt.ts";
import { idInput } from "./validation.ts";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const newestObservation = [
  sql`${cabinetObservation.observedAt} desc nulls last`,
  sql`${cabinetObservation.receivedAt} desc nulls last`,
  sql`${cabinetObservation.id} desc nulls last`,
] as const;

export async function lockClimate(tx: Transaction, id: string) {
  const [row] = await tx.select({
    id: cabinet.id, limits: cabinet.climateLimits, alert: cabinet.climateAlert,
  }).from(cabinet).where(eq(cabinet.id, id)).for("no key update");
  return row;
}

export async function latestClimate(tx: Transaction, id: string) {
  const [reading] = await tx.select({
    id: cabinetObservation.id, data: cabinetObservation.data, observedAt: cabinetObservation.observedAt,
  })
    .from(cabinetObservation).where(and(eq(cabinetObservation.cabinetId, id), eq(cabinetObservation.topic, "climate")))
    .orderBy(...newestObservation).limit(1);
  return reading;
}

export async function updateClimateAlerts(tx: Transaction, row: NonNullable<Awaited<ReturnType<typeof lockClimate>>>,
  readings: { data: unknown; observedAt: Date }[], now: Date, actorId?: string) {
  const initial = row.alert ?? normalClimate;
  let previous = initial;
  const transitions: (typeof event.$inferInsert)[] = [];
  for (const reading of readings) {
    if (reading.observedAt.getTime() < now.getTime() - climateFreshMs) continue;
    const values = esp32Telemetry.climate.safeParse(reading.data).data;
    if (!values) continue;
    const next = evaluateClimate(values, row.limits ?? defaultClimateLimits, previous);
    if (previous.temperature === next.temperature && previous.humidity === next.humidity) continue;
    transitions.push({
      type: "cabinet_climate_changed", objectId: row.id, userId: actorId ?? null,
      description: `Temperatur ${alertLabels[previous.temperature]} → ${alertLabels[next.temperature]} (${values.temp_c} °C), luftfugtighed ${alertLabels[previous.humidity]} → ${alertLabels[next.humidity]} (${values.humidity_pct} %)`,
    });
    previous = next;
  }
  if (transitions.length) {
    await tx.update(cabinet).set({ climateAlert: previous }).where(eq(cabinet.id, row.id));
    await tx.insert(event).values(transitions);
  }
}

export async function changeClimateLimits(db: Database, actor: Actor | null, rawId: unknown, input: unknown, now = new Date()) {
  const administrator = authorizeAdmin(actor);
  const id = idInput.parse(rawId);
  const limits = climateLimits.parse(input);
  return db.transaction(async (tx) => {
    const [active] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, administrator.id), eq(user.active, true), eq(user.role, "admin"))).for("share");
    if (!active) throw new AccessDenied("Administratoradgang kræves");
    const row = await lockClimate(tx, id);
    if (!row) throw new Error("Skabet findes ikke");
    const previous = row.limits ?? defaultClimateLimits;
    if (Object.keys(limits).every((key) => limits[key as keyof typeof limits] === previous[key as keyof typeof limits])) return limits;
    await tx.update(cabinet).set({ climateLimits: limits }).where(eq(cabinet.id, id));
    await tx.insert(event).values({
      type: "cabinet_thresholds_updated", objectId: id, userId: active.id,
      description: `Temperatur ${previous.tempWarning}/${previous.tempCritical} → ${limits.tempWarning}/${limits.tempCritical} °C, luftfugtighed ${previous.humidityWarning}/${previous.humidityCritical} → ${limits.humidityWarning}/${limits.humidityCritical} % (advarsel/kritisk)`,
    });
    const reading = await latestClimate(tx, id);
    if (reading) await updateClimateAlerts(tx, { ...row, limits }, [reading], now, active.id);
    return limits;
  });
}
