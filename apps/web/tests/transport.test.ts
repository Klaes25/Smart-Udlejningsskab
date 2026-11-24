import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";

afterEach(() => vi.unstubAllEnvs());

it("binder Host og HSTS til den konfigurerede origin", () => {
  vi.stubEnv("BETTER_AUTH_URL", "https://skab.example.test");
  const request = (host: string) => new NextRequest("https://skab.example.test/login", { headers: { host } });
  expect(proxy(request("skab.example.test")).headers.get("strict-transport-security")).toBe("max-age=31536000");
  expect(proxy(request("other.example.test")).status).toBe(400);
  vi.stubEnv("BETTER_AUTH_URL", "http://127.0.0.1:3000");
  expect(proxy(request("127.0.0.1:3000")).headers.get("strict-transport-security")).toBeNull();
});
