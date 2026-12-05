import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Kører efter administration.e2e.ts, som gemmer administratorens session i test-results/admin.json.
// Hændelserne sendes ad samme vej som Pi-tjenesten: POST /api/pi/haendelser med skabets token.

let clock = Date.now() - 20_000;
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
  test.setTimeout(60_000);
  clock = Date.now() - 20_000;
  const context = await browser.newContext({ storageState: "test-results/admin.json" });
  const page = await context.newPage();

  await page.goto("/admin");
  await expect(part(page, "Låge")).toContainText("Ukendt");
  await expect(part(page, "Låge")).toContainText("Ingen måling");
  await expect(part(page, "ESP32")).toContainText("Ingen melding fra ESP32");

  await send(request, event("arduino/forbindelse", { status: "online" }), event("laage/status", { lukket: true }));
  await expect(part(page, "Låge")).toContainText("Lukket", { timeout: 10_000 });
  await expect(part(page, "ESP32")).toContainText("Online");
  await expect(part(page, "Låseposition")).toContainText("Ukendt");

  await send(request, event("laage/status", { lukket: false }));
  await expect(part(page, "Låge")).toContainText("Åben", { timeout: 10_000 });

  // Når ESP32'en går offline, må den sidste lågeværdi ikke se ud som den nuværende.
  await send(request, event("arduino/forbindelse", { status: "offline" }));
  await expect(part(page, "ESP32")).toContainText("Offline", { timeout: 10_000 });
  await expect(part(page, "Låge")).toContainText("Ukendt");
  await expect(part(page, "Låge")).toContainText("Sidst målt: Åben");
  await page.getByRole("link", { name: "Afstem skab" }).click();
  await expect(page.getByRole("heading", { name: "Afstem skab · E2E-skab" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fysisk afstemning" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Gem afstemning/ })).toHaveCount(0);

  await context.close();
});

test("Pi-modtageren afviser hændelser uden gyldigt token", async ({ request }) => {
  const response = await request.post("/api/pi/haendelser", {
    headers: { Authorization: `Bearer ${"x".repeat(43)}` },
    data: { skab: "skab1", haendelser: [event("laage/status", { lukket: true })] },
  });
  expect(response.status()).toBe(401);
});

test("administrator følger klima, heartbeat og historik og kan gemme grænser", async ({ browser, request }) => {
  test.setTimeout(60_000);
  const anonymous = await request.get("/api/admin/skabe");
  expect(anonymous.status()).toBe(401);
  expect(anonymous.headers()["cache-control"]).toBe("private, no-store");

  const context = await browser.newContext({ storageState: "test-results/admin.json" });
  const page = await context.newPage();
  await page.goto("/admin");
  const cabinet = page.getByRole("listitem", { name: "E2E-skab" });
  await expect(cabinet.getByText("Ingen data", { exact: true })).toHaveCount(2);
  await expect(part(page, "Raspberry Pi")).toContainText("Ukendt");
  await cabinet.getByText("Klimahistorik", { exact: true }).click();
  await expect(cabinet.getByText("Ingen målinger i perioden.")).toHaveCount(2);

  clock = Date.now() - 3_000;
  const readings = { schema: 3, locker_id: "01", boot_id: "a".repeat(32), temp_c: 41.2, humidity_pct: 43 };
  await send(request, event("climate", readings),
    { ...event("pi/heartbeat", {}), modtaget_utc: new Date().toISOString() });
  await expect(part(page, "Temperatur")).toContainText("41,2 °C", { timeout: 10_000 });
  await expect(part(page, "Temperatur")).toContainText("Kritisk");
  await expect(part(page, "Raspberry Pi")).toContainText("Online");
  await expect(cabinet.getByRole("img", { name: "Temperatur over tid" })).toBeVisible();
  await cabinet.getByLabel("Periode").selectOption("day");
  await expect(cabinet.getByRole("img", { name: "Luftfugtighed over tid" })).toBeVisible();

  await cabinet.getByText("Klimagrænser", { exact: true }).click();
  await cabinet.getByLabel("Temperaturadvarsel (°C)").fill("45");
  await cabinet.getByLabel("Kritisk temperatur (°C)").fill("50");
  await cabinet.getByRole("button", { name: "Gem klimagrænser" }).click();
  await expect(cabinet.getByText("Klimagrænserne er gemt.")).toBeVisible();
  await expect(part(page, "Temperatur")).toContainText("Normal", { timeout: 10_000 });
  await expect(page.getByRole("img", { name: "Temperatur over tid" })).toBeVisible();

  let snapshotRequests = 0;
  await page.route(/\/api\/admin\/skabe$/, async (route) => {
    snapshotRequests++;
    await route.fulfill({ status: 503 });
  });
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Cover a full polling interval while the document is hidden.
  const before = snapshotRequests;
  await new Promise((resolve) => setTimeout(resolve, 5200));
  expect(snapshotRequests).toBe(before);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(cabinet.getByText("Forældet", { exact: true })).toHaveCount(2, { timeout: 8000 });
  await expect(part(page, "Temperatur")).toContainText("41,2 °C", { timeout: 10_000 });
  await page.unroute(/\/api\/admin\/skabe$/);
  await expect(cabinet.getByText("Forældet", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  await context.close();
});
