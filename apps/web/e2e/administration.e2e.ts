import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const borrower = {
  name: "E2E Låner",
  email: "e2e-laaner@example.test",
  password: randomBytes(18).toString("base64url"),
};

async function logIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Adgangskode").fill(password);
  await page.getByRole("button", { name: "Log ind" }).click();
}

// Testene bygger på hinanden: administratoren opretter udstyr og en låner, som derefter logger ind.
test.describe.serial("administrator og låner", () => {
  test("administratoren logger ind og ser overblikket", async ({ page }) => {
    await logIn(page, process.env.E2E_ADMIN_EMAIL!, process.env.E2E_ADMIN_PASSWORD!);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { name: "Overblik" })).toBeVisible();
    await page.context().storageState({ path: "test-results/admin.json" });
  });

  test("administratoren opretter udstyr, som vises i beholdningen", async ({ browser }) => {
    const context = await browser.newContext({ storageState: "test-results/admin.json" });
    const page = await context.newPage();
    await page.goto("/admin/udstyr/nyt");
    await page.getByLabel("Navn").fill("E2E USB-stik");
    await page.getByLabel("Kategori").fill("Testudstyr");
    await page.getByLabel("Serienummer").fill("E2E-001");
    await page.getByRole("button", { name: "Opret udstyr" }).click();
    await expect(page).toHaveURL(/\/admin\/udstyr$/);
    await expect(page.getByRole("link", { name: "E2E USB-stik" })).toBeVisible();
    await context.close();
  });

  test("administratoren opretter en låner", async ({ browser }) => {
    const context = await browser.newContext({ storageState: "test-results/admin.json" });
    const page = await context.newPage();
    await page.goto("/admin/brugere");
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Opret låner" }) });
    await form.getByLabel("Navn").fill(borrower.name);
    await form.getByLabel("E-mail").fill(borrower.email);
    await form.getByLabel("Adgangskode").fill(borrower.password);
    await form.getByRole("button", { name: "Opret låner" }).click();
    await expect(page.getByRole("status")).toHaveText("Lånerkontoen er oprettet.");
    await expect(page.getByRole("region", { name: "Brugertabel" }).getByText(borrower.email)).toBeVisible();
    await context.close();
  });

  // Login er begrænset til 5 forsøg i minuttet, så låneren logger kun ind én gang.
  test("låneren ser sit brugerområde, men ikke administrationen, og kan logge ud", async ({ page }) => {
    await logIn(page, borrower.email, borrower.password);
    await expect(page).toHaveURL(/\/bruger$/);
    await expect(page.getByRole("heading", { name: "Brugerområde" })).toBeVisible();
    await expect(page.getByText("E2E USB-stik")).toBeVisible();
    await expect(page.getByRole("link", { name: "Administration" })).toHaveCount(0);

    expect((await page.request.get("/api/admin/skabe")).status()).toBe(403);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/bruger$/);
    await page.goto("/admin/brugere");
    await expect(page).toHaveURL(/\/bruger$/);

    await page.getByRole("button", { name: "Log ud" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/bruger");
    await expect(page).toHaveURL(/\/login$/);
  });
});
