import { describe, expect, it } from "vitest";
import { describeCabinetState } from "../lib/cabinet-state";

const at = new Date("2026-12-03T10:00:00Z");
const format = (date: Date) => date.toISOString();
const online = { data: { status: "online" }, observedAt: at };
const offline = { data: { status: "offline" }, observedAt: at };

describe("skabets tilstand på dashboardet", () => {
  it("viser alt som ukendt uden målinger", () => {
    const state = describeCabinetState({}, format);
    expect(state.door).toMatchObject({ label: "Ukendt", detail: "Ingen måling" });
    expect(state.lock).toMatchObject({ label: "Ukendt", detail: "Ingen måling" });
    expect(state.esp32).toMatchObject({ label: "Ukendt", detail: "Ingen melding fra ESP32" });
  });

  it("viser lukket og åben låge, når ESP32 er online", () => {
    const closed = describeCabinetState({ "arduino/forbindelse": online, "laage/status": { data: { lukket: true }, observedAt: at } }, format);
    expect(closed.door).toEqual({ label: "Lukket", tone: "green", detail: `Målt ${at.toISOString()}` });
    expect(closed.esp32).toMatchObject({ label: "Online", tone: "green" });
    const open = describeCabinetState({ "arduino/forbindelse": online, "laage/status": { data: { lukket: false }, observedAt: at } }, format);
    expect(open.door).toMatchObject({ label: "Åben", tone: "amber" });
  });

  it("viser lås som låst og ulåst, når ESP32 er online", () => {
    expect(describeCabinetState({ "arduino/forbindelse": online, "laas/status": { data: { laast: true }, observedAt: at } }, format).lock.label).toBe("Låst");
    expect(describeCabinetState({ "arduino/forbindelse": online, "laas/status": { data: { laast: false }, observedAt: at } }, format).lock.label).toBe("Ulåst");
  });

  it("viser en gammel værdi som ukendt, når ESP32 er offline eller ukendt", () => {
    const door = { data: { lukket: true }, observedAt: at };
    const whenOffline = describeCabinetState({ "arduino/forbindelse": offline, "laage/status": door }, format);
    expect(whenOffline.door).toEqual({ label: "Ukendt", tone: "neutral", detail: `Sidst målt: Lukket, ${at.toISOString()}` });
    expect(whenOffline.esp32).toMatchObject({ label: "Offline", tone: "amber" });
    expect(describeCabinetState({ "laage/status": door }, format).door.label).toBe("Ukendt");
  });

  it("behandler ugyldige data som ukendte", () => {
    const state = describeCabinetState({
      "arduino/forbindelse": { data: { status: "måske" }, observedAt: at },
      "laage/status": { data: { lukket: "ja" }, observedAt: at },
    }, format);
    expect(state.esp32.label).toBe("Ukendt");
    expect(state.door).toMatchObject({ label: "Ukendt", detail: "Ingen måling" });
  });

  it("bruger ESP32's aktuelle lågemåling og bevarer den særskilte låsemåling", () => {
    const header = { schema: 3, locker_id: "01", boot_id: "a".repeat(32) };
    const status = { data: { ...header, online: true }, observedAt: at };
    const state = { data: { ...header, door_known: true, door_closed: false, lock_ready: true }, observedAt: at };
    const lock = { data: { laast: true }, observedAt: at };
    expect(describeCabinetState({ status, state, "laas/status": lock }, format, at))
      .toMatchObject({ esp32: { label: "Online" }, door: { label: "Åben" }, lock: { label: "Låst" } });
    expect(describeCabinetState({ status, state }, format, at).lock.label).toBe("Ukendt");
    const unknown = { ...state, data: { ...state.data, door_known: false } };
    expect(describeCabinetState({ status, state: unknown }, format, at).door.label).toBe("Ukendt");
    const oldBoot = { ...state, data: { ...state.data, boot_id: "b".repeat(32) } };
    expect(describeCabinetState({ status, state: oldBoot }, format, at).door.label).toBe("Ukendt");
    const later = new Date(at.getTime() + 121_000);
    expect(describeCabinetState({ status, state }, format, later).door.label).toBe("Ukendt");
    expect(describeCabinetState({ status: { ...status, data: { ...header, online: false } }, state }, format, at))
      .toMatchObject({ esp32: { label: "Offline" }, door: { label: "Ukendt" } });
  });
});
