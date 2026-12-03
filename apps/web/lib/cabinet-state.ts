import { z } from "zod";

/** Emner, dashboardet viser som skabets tilstand. */
export const stateTopics = ["laage/status", "laas/status", "arduino/forbindelse"] as const;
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

/**
 * Omsætter de seneste observationer til tekst til dashboardet.
 *
 * Pi'en sender kun en tilstand, når den ændrer sig. Lågens og låsens seneste værdi er derfor kun
 * aktuel, så længe ESP32'en er online. Er den offline eller ukendt, vises tilstanden som ukendt med
 * den sidste måling som oplysning, så en gammel værdi aldrig ser ud som den nuværende.
 */
export function describeCabinetState(readings: LatestReadings, format: Format) {
  const link = readings["arduino/forbindelse"];
  const linkState = link && connection.safeParse(link.data).data?.status;
  const online = linkState === "online";

  const esp32: StateLabel = linkState === "online" ? { label: "Online", tone: "green", detail: `Siden ${format(link!.observedAt)}` }
    : linkState === "offline" ? { label: "Offline", tone: "amber", detail: `Siden ${format(link!.observedAt)}` }
    : { label: "Ukendt", tone: "neutral", detail: "Ingen melding fra ESP32" };

  function physical(reading: Reading | undefined, parse: (data: unknown) => boolean | undefined, yes: string, no: string, yesTone: StateLabel["tone"]): StateLabel {
    const value = reading ? parse(reading.data) : undefined;
    if (value === undefined) return { label: "Ukendt", tone: "neutral", detail: "Ingen måling" };
    const text = value ? yes : no;
    if (!online) return { label: "Ukendt", tone: "neutral", detail: `Sidst målt: ${text}, ${format(reading!.observedAt)}` };
    return { label: text, tone: value ? yesTone : "amber", detail: `Målt ${format(reading!.observedAt)}` };
  }

  return {
    door: physical(readings["laage/status"], (data) => door.safeParse(data).data?.lukket, "Lukket", "Åben", "green"),
    lock: physical(readings["laas/status"], (data) => lock.safeParse(data).data?.laast, "Låst", "Ulåst", "green"),
    esp32,
  };
}
