import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";

const handler = vi.hoisted(() => vi.fn());
vi.mock("../lib/auth", () => ({
  authConfig: () => ({ baseURL: "https://skab.example.test" }),
  getAuth: () => ({ handler }),
}));
const origin = "https://skab.example.test";
const login = origin + "/api/auth/sign-in/email";
const headers = { origin, "content-type": "application/json" };
beforeEach(() => { handler.mockReset(); });

it("afgrænser login på faktiske bytes og afviser ugyldige JSON-typer", async () => {
  for (const body of [" ".repeat(4097), "null", "[]", "{}"]) {
    expect((await POST(new Request(login, { method: "POST", headers, body }))).status).toBe(400);
  }
  expect(handler).not.toHaveBeenCalled();
});

it("sender kun godkendte felter og headere til auth og returnerer tomt svar", async () => {
  handler.mockImplementation(async (request: Request) => {
    expect(request.headers.get("x-forwarded-for")).toBeNull();
    expect(request.url).toBe(login);
    return Response.json({ internal: "test marker" }, { headers: { "x-internal": "test marker" } });
  });
  const response = await POST(new Request(login, {
    method: "POST", headers: { ...headers, "x-forwarded-for": "192.0.2.1" },
    body: JSON.stringify({ email: "borrower@example.test", password: "fixture" }),
  }));
  expect(response.status).toBe(204);
  expect(response.headers.get("x-internal")).toBeNull();
  expect(await response.text()).toBe("");
  expect(response.headers.get("cache-control")).toContain("no-store");
});

it("afviser ukendt rute og origin før kald til auth", async () => {
  expect((await POST(new Request(origin + "/api/auth/unknown", { method: "POST" }))).status).toBe(404);
  expect((await POST(new Request(login, { method: "POST" }))).status).toBe(403);
  expect(handler).not.toHaveBeenCalled();
});
