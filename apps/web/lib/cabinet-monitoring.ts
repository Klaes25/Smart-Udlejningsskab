import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { cabinet, cabinetObservation } from "../db/schema.ts";
import { describeCabinetState, describeClimate } from "./cabinet-state.ts";
import { defaultClimateLimits, periods, type Period } from "./climate.ts";
import { cabinetMonitoringRows } from "./data.ts";
import { formatDate } from "./presentation.ts";

export async function monitorCabinets(db: Database, now = new Date()) {
  const rows = await cabinetMonitoringRows(db);
  return rows.map(({ id, name, description, status, lastObservedAt, readings, limits, alert }) => ({
    id, name, description, status,
    lastContact: readings["pi/heartbeat"]?.observedAt.toISOString() ?? null,
    lastObservation: lastObservedAt ? new Date(lastObservedAt).toISOString() : null,
    hardware: describeCabinetState(readings, (date) => formatDate(date, true), now),
    climate: describeClimate(readings.climate, alert, limits ?? defaultClimateLimits, now),
    limits: limits ?? defaultClimateLimits,
  }));
}
export type CabinetMonitor = Awaited<ReturnType<typeof monitorCabinets>>[number];

type Bucket = { at: number; count: number; tempmin: number; tempmax: number; tempsum: number;
  humiditymin: number; humiditymax: number; humiditysum: number };

export async function cabinetClimateHistory(db: Database, id: string, period: Period, now = new Date()) {
  const { seconds, bucket } = periods[period];
  const end = now.getTime();
  const start = end - seconds * 1000;
  const from = new Date(start).toISOString();
  const to = now.toISOString();
  const rows = await db.execute<Bucket>(sql`
    select (floor(extract(epoch from observed_at) / ${bucket}) * ${bucket} * 1000)::float8 as at,
      count(*)::int as count, min(t) as tempmin, max(t) as tempmax, sum(t) as tempsum,
      min(h) as humiditymin, max(h) as humiditymax, sum(h) as humiditysum
    from (
      select observed_at, (data->>'temp_c')::float8 as t, (data->>'humidity_pct')::float8 as h
      from ${cabinetObservation}
      where cabinet_id = ${id} and topic = 'climate' and observed_at >= ${from}::timestamptz and observed_at <= ${to}::timestamptz
    ) readings group by 1 order by 1
  `);
  const count = rows.reduce((total, row) => total + row.count, 0);
  const stats = (min: "tempmin" | "humiditymin", max: "tempmax" | "humiditymax", sum: "tempsum" | "humiditysum") =>
    count ? { min: Math.min(...rows.map((row) => row[min])), max: Math.max(...rows.map((row) => row[max])),
      avg: rows.reduce((total, row) => total + row[sum], 0) / count } : null;
  return {
    start, end, bucketMs: bucket * 1000,
    points: rows.map((row) => ({
      at: row.at, temperature: row.tempsum / row.count, humidity: row.humiditysum / row.count,
    })),
    temperature: stats("tempmin", "tempmax", "tempsum"),
    humidity: stats("humiditymin", "humiditymax", "humiditysum"),
  };
}
export type ClimateHistory = Awaited<ReturnType<typeof cabinetClimateHistory>>;

/** Kør som databaseejer. Behold seneste række pr. skab og emne til sidste kendte tilstand. */
export async function pruneMonitoring(db: Database) {
  const rows = await db.execute(sql`
    delete from ${cabinetObservation} o
    using (
      select old.id from ${cabinetObservation} old
      where ((old.topic = 'climate' and old.observed_at < now() - interval '90 days')
             or (old.topic in ('state', 'pi/heartbeat') and old.observed_at < now() - interval '7 days'))
        and old.id <> (select newest.id from ${cabinetObservation} newest
          where newest.cabinet_id = old.cabinet_id and newest.topic = old.topic
          order by newest.observed_at desc nulls last, newest.received_at desc nulls last, newest.id desc nulls last limit 1)
        and (old.topic <> 'state' or old.data->>'door_known' is distinct from 'true'
          or old.id <> (select measured.id from ${cabinetObservation} measured
            where measured.cabinet_id = old.cabinet_id and measured.topic = 'state' and measured.data->>'door_known' = 'true'
            order by measured.observed_at desc nulls last, measured.received_at desc nulls last, measured.id desc nulls last limit 1))
      order by old.observed_at limit 10000
    ) expired where o.id = expired.id
  `);
  return rows.count;
}

export async function cabinetExists(db: Database, id: string) {
  return Boolean((await db.execute(sql`select id from ${cabinet} where id = ${id}`)).length);
}
