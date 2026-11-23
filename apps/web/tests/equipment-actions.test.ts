import { expect, it, vi } from "vitest";
import { saveEquipment } from "../app/admin/udstyr/actions";
import { changeEquipment } from "../lib/data";
import { headers } from "next/headers";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("../db/client", () => ({ getDb: () => ({}) }));
vi.mock("../lib/session", () => ({ currentActor: async () => ({ role: "admin", id: "fixture" }) }));
vi.mock("../lib/auth", () => ({ authConfig: () => ({ baseURL: "https://skab.example.test" }) }));
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(), changeEquipment: vi.fn(),
}));

it("afviser fremmed origin og ukendt udstyrshandling før databasen", async () => {
  vi.mocked(headers).mockResolvedValue(new Headers());
  expect(await saveEquipment({ kind: "create" }, {}, new FormData())).toHaveProperty("error");
  vi.mocked(headers).mockResolvedValue(new Headers({ origin: "https://skab.example.test" }));
  // @ts-expect-error Incoming serialized arguments are not constrained by TypeScript.
  expect(await saveEquipment({ kind: "unknown" }, {}, new FormData())).toHaveProperty("error");
  expect(changeEquipment).not.toHaveBeenCalled();
});
