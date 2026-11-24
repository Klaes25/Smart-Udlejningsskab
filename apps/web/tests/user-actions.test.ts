import { beforeEach, describe, expect, it, vi } from "vitest";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { saveUser } from "../app/admin/brugere/actions";
import { currentActor } from "../lib/session";
import { changeUser } from "../lib/users";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../lib/session", () => ({ currentActor: vi.fn() }));
vi.mock("../lib/auth", () => ({ authConfig: () => ({ baseURL: "https://skab.example.test" }) }));
vi.mock("../db/client", () => ({ getDb: () => ({}) }));
vi.mock("../lib/users", async (original) => ({
  ...await original<typeof import("../lib/users")>(),
  changeUser: vi.fn().mockResolvedValue("user-id"),
}));

describe("brugerserverhandling", () => {
  const origin = "https://skab.example.test";
  const admin = { id: "admin-id", role: "admin" } as NonNullable<Awaited<ReturnType<typeof currentActor>>>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(headers).mockResolvedValue(new Headers({ origin }));
    vi.mocked(currentActor).mockResolvedValue(admin);
  });

  it.each([null, "https://foreign.example.test"])("afviser manglende eller fremmed origin (%s)", async (value) => {
    vi.mocked(headers).mockResolvedValue(new Headers(value ? { origin: value } : {}));
    expect(await saveUser({ kind: "create" }, {}, new FormData())).toHaveProperty("error");
    expect(currentActor).not.toHaveBeenCalled();
    expect(changeUser).not.toHaveBeenCalled();
  });

  it.each([null, "borrower"])("afviser manglende session eller lånerrolle (%s)", async (role) => {
    vi.mocked(currentActor).mockResolvedValue(role ? { ...admin, role } : null);
    expect(await saveUser({ kind: "create" }, {}, new FormData())).toHaveProperty("error");
    expect(changeUser).not.toHaveBeenCalled();
  });

  it("afviser ugyldigt handlingsmål før skrivning", async () => {
    expect(await saveUser({ kind: "deactivate", id: "invalid" }, {}, new FormData())).toHaveProperty("error");
    expect(changeUser).not.toHaveBeenCalled();
  });

  it("videresender kun tilladte felter og opdaterer visningen efter oprettelse", async () => {
    const form = new FormData();
    form.set("name", "Låner");
    form.set("email", "loaner@example.test");
    form.set("password", "test-only-password");
    form.set("role", "admin");
    expect(await saveUser({ kind: "create" }, {}, form)).toHaveProperty("success");
    expect(changeUser).toHaveBeenCalledWith(expect.anything(), admin, {
      kind: "create", input: { name: "Låner", email: "loaner@example.test", password: "test-only-password" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/brugere");
  });
});
