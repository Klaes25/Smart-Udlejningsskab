import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Kører efter administration.e2e.ts, som gemmer administratorens session i test-results/admin.json.
// Hændelserne sendes ad samme vej som Pi-tjenesten: POST /api/pi/haendelser med skabets token.

let clock = Date.now() - 120_000;
function event(emne: string, data: object) {
  clock += 1_000;
  return { haendelse_uuid: randomUUID(), skab: "skab1", emne, data, modtaget_utc: new Date(clock).toISOString() };
}

async function send(request: APIRequestContext, ...haendelser: object[]) {
  const response = await request.post("/api/pi/haendelser", {
    headers: { Authorization: `Bearer ${process.env.E2E_CABINET_TOKEN}` },
    data: { skab: "skab1", haendelser },
  });
  expect(response.status()).toBe(200);
  expect((await response.json()).afvist).toEqual([]);
}

function part(page: Page, name: string) {
  return page.getByRole("listitem", { name: "E2E-skab" })
    .locator("div", { has: page.locator("dt", { hasText: new RegExp(`^${name}$`) }) }).locator("dd");
}

test("dashboardet viser skabets låge og forbindelse fra Pi'ens hændelser", async ({ browser, request }) => {
  const context = await browser.newContext({ storageState: "test-results/admin.json" });
  const page = await context.newPage();

  await page.goto("/admin");
  await expect(part(page, "Låge")).toContainText("Ukendt");
  await expect(part(page, "Låge")).toContainText("Ingen måling");
  await expect(part(page, "ESP32")).toContainText("Ingen melding fra ESP32");

  await send(request, event("arduino/forbindelse", { status: "online" }), event("laage/status", { lukket: true }));
  await page.reload();
  await expect(part(page, "Låge")).toContainText("Lukket");
  await expect(part(page, "ESP32")).toContainText("Online");
  await expect(part(page, "Lås")).toContainText("Ukendt");

  await send(request, event("laage/status", { lukket: false }));
  await page.reload();
  await expect(part(page, "Låge")).toContainText("Åben");

  // Når ESP32'en går offline, må den sidste lågeværdi ikke se ud som den nuværende.
  await send(request, event("arduino/forbindelse", { status: "offline" }));
  await page.reload();
  await expect(part(page, "ESP32")).toContainText("Offline");
  await expect(part(page, "Låge")).toContainText("Ukendt");
  await expect(part(page, "Låge")).toContainText("Sidst målt: Åben");

  await context.close();
});

test("Pi-modtageren afviser hændelser uden gyldigt token", async ({ request }) => {
  const response = await request.post("/api/pi/haendelser", {
    headers: { Authorization: `Bearer ${"x".repeat(43)}` },
    data: { skab: "skab1", haendelser: [event("laage/status", { lukket: true })] },
  });
  expect(response.status()).toBe(401);
});
