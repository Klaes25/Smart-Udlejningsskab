import { afterEach, describe, expect, it, vi } from "vitest";
import { androidAssetStatements } from "../lib/android-app-links";
import manifest from "../app/manifest";

const print = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0").toUpperCase()).join(":");
const { GET } = await import("../app/.well-known/assetlinks.json/route");

describe("androidAssetStatements", () => {
  it("bygger en erklæring ud fra pakkenavn og fingeraftryk", () => {
    expect(androidAssetStatements({ ANDROID_PACKAGE_NAME: "dk.udlejningsskab.twa", ANDROID_CERT_SHA256: print.toLowerCase() })).toEqual([{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: "dk.udlejningsskab.twa", sha256_cert_fingerprints: [print] },
    }]);
  });

  it("tillader flere fingeraftryk adskilt af komma", () => {
    const result = androidAssetStatements({ ANDROID_PACKAGE_NAME: "dk.udlejningsskab.twa", ANDROID_CERT_SHA256: `${print}, ${print}` });
    expect(result?.[0].target.sha256_cert_fingerprints).toHaveLength(2);
  });

  it.each([
    [{}],
    [{ ANDROID_PACKAGE_NAME: "dk.udlejningsskab.twa" }],
    [{ ANDROID_PACKAGE_NAME: "ugyldigt", ANDROID_CERT_SHA256: print }],
    [{ ANDROID_PACKAGE_NAME: "dk.udlejningsskab.twa", ANDROID_CERT_SHA256: "AB:CD" }],
    [{ ANDROID_PACKAGE_NAME: "dk.udlejningsskab.twa", ANDROID_CERT_SHA256: `${print},` }],
  ])("afviser manglende eller ugyldig konfiguration %#", (env) => {
    expect(androidAssetStatements(env)).toBeNull();
  });
});

describe("GET /.well-known/assetlinks.json", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("svarer 404, når Android-appen ikke er konfigureret", async () => {
    vi.stubEnv("ANDROID_PACKAGE_NAME", "");
    vi.stubEnv("ANDROID_CERT_SHA256", "");
    const response = GET();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returnerer erklæringen som JSON", async () => {
    vi.stubEnv("ANDROID_PACKAGE_NAME", "dk.udlejningsskab.twa");
    vi.stubEnv("ANDROID_CERT_SHA256", print);
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect((await response.json())[0].target.package_name).toBe("dk.udlejningsskab.twa");
  });
});

describe("manifest", () => {
  it("kan installeres som app og har et maskerbart ikon", () => {
    const m = manifest();
    expect(m).toMatchObject({ lang: "da", display: "standalone", start_url: "/", scope: "/" });
    expect(m.icons?.some((icon) => icon.purpose === "maskable" && icon.sizes === "512x512")).toBe(true);
    expect(m.icons?.some((icon) => icon.sizes === "192x192")).toBe(true);
  });
});
