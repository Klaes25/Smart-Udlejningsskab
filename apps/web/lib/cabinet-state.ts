import { z } from "zod";
import { esp32Telemetry } from "./esp32-mqtt.ts";
import { alertLabels, climateFreshMs, evaluateClimate, normalClimate, type ClimateAlert, type ClimateLimits } from "./climate.ts";

export const stateTopics = ["status", "state", "laage/status", "laas/status", "arduino/forbindelse", "pi/heartbeat", "climate"] as const;
export type StateTopic = (typeof stateTopics)[number];

export interface Reading { data: unknown; observedAt: Date }
export type LatestReadings = Partial<Record<StateTopic, Reading>> & { lastKnownDoor?: Reading };

export interface StateLabel {
  label: string;
  tone: "neutral" | "green" | "amber" | "red";
  detail: string;
}

const door = z.object({ lukket: z.boolean() });
const lock = z.object({ laast: z.boolean() });
const connection = z.object({ status: z.enum(["online", "offline"]) });

type Format = (date: Date) => string;
const esp32TimeoutMs = 120_000;
const piTimeoutMs = 90_000;

function physical(reading: Reading | undefined, value: boolean | undefined, online: boolean,
  format: Format, yes: string, no: string): StateLabel {
  if (!reading || value === undefined) return { label: "Ukendt", tone: "neutral", detail: "Ingen måling" };
  const text = value ? yes : no;
  if (!online) return { label: "Ukendt", tone: "amber", detail: `Sidst målt: ${text}, ${format(reading.observedAt)}` };
  return { label: text, tone: value ? "green" : "amber", detail: `Målt ${format(reading.observedAt)}` };
}

function measuredLock(reading: Reading | undefined, online: boolean, format: Format) {
  return physical(reading, lock.safeParse(reading?.data).data?.laast, online, format, "Låst", "Ulåst");
}

function linkLabel(label: "Online" | "Offline", detail: string): StateLabel {
  return { label, tone: label === "Online" ? "green" : "red", detail };
}

const fresh = (reading: Reading, now: Date, timeout: number) => now.getTime() - reading.observedAt.getTime() <= timeout;

export function describeCabinetState(readings: LatestReadings, format: Format, now = new Date()): {
  door: StateLabel;
  lock: StateLabel;
  lockControl: StateLabel;
  esp32: StateLabel;
  pi: StateLabel;
} {
  const heartbeat = readings["pi/heartbeat"];
  const pi = heartbeat
    ? linkLabel(fresh(heartbeat, now, piTimeoutMs) ? "Online" : "Offline", `Seneste kontakt ${format(heartbeat.observedAt)}`)
    : { label: "Ukendt", tone: "neutral" as const, detail: "Ingen kontakt med Azure registreret" };
  const status = readings.status;
  const state = readings.state;
  const lockReading = readings["laas/status"];
  const oldDoor = readings["laage/status"];
  if (status || state) {
    const link = esp32Telemetry.status.safeParse(status?.data).data;
    const locker = esp32Telemetry.state.safeParse(state?.data).data;
    const currentBoot = Boolean(link?.online && locker && status && state
      && locker.locker_id === link.locker_id && locker.boot_id === link.boot_id && state.observedAt >= status.observedAt);
    const online = Boolean(currentBoot && state && fresh(state, now, esp32TimeoutMs));
    const esp32 = link?.online === false && status
      ? linkLabel("Offline", `Siden ${format(status.observedAt)}`)
      : currentBoot && state
        ? linkLabel(online ? "Online" : "Offline", `Seneste kontakt med Pi ${format(state.observedAt)}`)
        : { label: "Ukendt", tone: "neutral" as const, detail: "Afventer live-tilstand fra ESP32" };
    const knownDoor = locker?.door_known ? state : readings.lastKnownDoor;
    const doorState = esp32Telemetry.state.safeParse(knownDoor?.data).data;
    return {
      door: physical(knownDoor, doorState?.door_closed, online && Boolean(locker?.door_known), format, "Lukket", "Åben"),
      lock: measuredLock(lockReading, Boolean(online && lockReading && status && lockReading.observedAt >= status.observedAt
        && fresh(lockReading, now, esp32TimeoutMs)), format),
      lockControl: !online || typeof locker?.lock_ready !== "boolean"
        ? { label: "Ukendt", tone: "neutral" as const, detail: "Ingen aktuel melding om låsestyring" }
        : locker.simulated === true
          ? { label: "Tørtest", tone: "amber" as const, detail: "Fysisk lås deaktiveret" }
          : { label: locker.lock_ready ? "Klar" : "Ikke klar", tone: locker.lock_ready ? "green" as const : "amber" as const, detail: "Fysisk position måles ikke" },
      esp32, pi,
    };
  }

  const legacy = readings["arduino/forbindelse"];
  const legacyStatus = connection.safeParse(legacy?.data).data?.status;
  const online = Boolean(legacy && legacyStatus === "online" && fresh(legacy, now, esp32TimeoutMs));
  const esp32 = legacy && legacyStatus
    ? linkLabel(online ? "Online" : "Offline", `Seneste kontakt med Pi ${format(legacy.observedAt)}`)
    : { label: "Ukendt", tone: "neutral" as const, detail: "Ingen melding fra ESP32" };
  return {
    door: physical(oldDoor, door.safeParse(oldDoor?.data).data?.lukket, online && Boolean(oldDoor && fresh(oldDoor, now, esp32TimeoutMs)), format, "Lukket", "Åben"),
    lock: measuredLock(lockReading, online && Boolean(lockReading && fresh(lockReading, now, esp32TimeoutMs)), format),
    lockControl: { label: "Ukendt", tone: "neutral" as const, detail: "Ingen aktuel melding om låsestyring" },
    esp32, pi,
  };
}

export function describeClimate(reading: Reading | undefined, alert: ClimateAlert | null, limits: ClimateLimits, now: Date) {
  const values = esp32Telemetry.climate.safeParse(reading?.data).data;
  if (!reading || !values) return null;
  const levels = alert ?? evaluateClimate(values, limits, normalClimate);
  return {
    at: reading.observedAt.toISOString(),
    stale: !fresh(reading, now, climateFreshMs),
    temperature: { value: values.temp_c, label: alertLabels[levels.temperature], level: levels.temperature },
    humidity: { value: values.humidity_pct, label: alertLabels[levels.humidity], level: levels.humidity },
  };
}
