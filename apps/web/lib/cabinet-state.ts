import { z } from "zod";
import { esp32Telemetry } from "./esp32-mqtt.ts";

/** Emner, dashboardet viser som skabets tilstand. */
export const stateTopics = ["status", "state", "laage/status", "laas/status", "arduino/forbindelse"] as const;
export type StateTopic = (typeof stateTopics)[number];

export interface Reading { data: unknown; observedAt: Date }
export type LatestReadings = Partial<Record<StateTopic, Reading>>;

export interface StateLabel {
  label: string;
  tone: "neutral" | "green" | "amber";
  detail: string;
}

// Data i databasen er valideret af Pi-modtageren, men kontrolleres igen ved læsning.
const door = z.object({ lukket: z.boolean() });
const lock = z.object({ laast: z.boolean() });
const connection = z.object({ status: z.enum(["online", "offline"]) });

type Format = (date: Date) => string;
const staleAfterMs = 120_000;

function physical(reading: Reading | undefined, value: boolean | undefined, online: boolean,
  format: Format, yes: string, no: string): StateLabel {
  if (!reading || value === undefined) return { label: "Ukendt", tone: "neutral", detail: "Ingen måling" };
  const text = value ? yes : no;
  if (!online) return { label: "Ukendt", tone: "neutral", detail: `Sidst målt: ${text}, ${format(reading.observedAt)}` };
  return { label: text, tone: value ? "green" : "amber", detail: `Målt ${format(reading.observedAt)}` };
}

function measuredLock(reading: Reading | undefined, online: boolean, format: Format) {
  return physical(reading, lock.safeParse(reading?.data).data?.laast, online, format, "Låst", "Ulåst");
}

function describeEsp32State(readings: LatestReadings, format: Format, now: Date) {
  const status = readings.status;
  const state = readings.state;
  const link = esp32Telemetry.status.safeParse(status?.data).data;
  const locker = esp32Telemetry.state.safeParse(state?.data).data;
  const fresh = Boolean(link?.online && locker && status && state
    && locker.locker_id === link.locker_id && locker.boot_id === link.boot_id
    && state.observedAt >= status.observedAt
    && now.getTime() - state.observedAt.getTime() <= staleAfterMs);
  const esp32: StateLabel = link?.online === false && status
    ? { label: "Offline", tone: "amber", detail: `Siden ${format(status.observedAt)}` }
    : fresh && status
      ? { label: "Online", tone: "green", detail: `Siden ${format(status.observedAt)}` }
      : { label: "Ukendt", tone: "neutral", detail: "Afventer aktuel tilstand fra ESP32" };
  const door: StateLabel = fresh && state && locker?.door_known
    ? { label: locker.door_closed ? "Lukket" : "Åben", tone: locker.door_closed ? "green" : "amber",
      detail: `Målt ${format(state.observedAt)}` }
    : { label: "Ukendt", tone: "neutral", detail: "Ingen aktuel måling" };
  const lockReading = readings["laas/status"];
  const lock = measuredLock(lockReading, Boolean(fresh && lockReading && status
    && lockReading.observedAt >= status.observedAt), format);
  return { door, lock, esp32 };
}

/**
 * Omsætter de seneste observationer til tekst til dashboardet.
 *
 * Pi'en sender kun en tilstand, når den ændrer sig. Lågens og låsens seneste værdi er derfor kun
 * aktuel, så længe ESP32'en er online. Er den offline eller ukendt, vises tilstanden som ukendt med
 * den sidste måling som oplysning, så en gammel værdi aldrig ser ud som den nuværende.
 */
export function describeCabinetState(readings: LatestReadings, format: Format, now = new Date()) {
  if (readings.status || readings.state) return describeEsp32State(readings, format, now);

  const link = readings["arduino/forbindelse"];
  const linkState = link && connection.safeParse(link.data).data?.status;
  const online = linkState === "online";

  const esp32: StateLabel = linkState === "online" ? { label: "Online", tone: "green", detail: `Siden ${format(link!.observedAt)}` }
    : linkState === "offline" ? { label: "Offline", tone: "amber", detail: `Siden ${format(link!.observedAt)}` }
    : { label: "Ukendt", tone: "neutral", detail: "Ingen melding fra ESP32" };

  const doorReading = readings["laage/status"];
  return {
    door: physical(doorReading, door.safeParse(doorReading?.data).data?.lukket, online, format, "Lukket", "Åben"),
    lock: measuredLock(readings["laas/status"], online, format),
    esp32,
  };
}
