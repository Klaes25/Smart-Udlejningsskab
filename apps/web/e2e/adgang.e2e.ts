import { expect, test } from "@playwright/test";

test.describe("adgang uden login", () => {
  test("administration og brugerområde sender til login", async ({ page }) => {
    for (const path of ["/admin", "/admin/udstyr", "/admin/brugere", "/bruger"]) {
      await page.goto(path);
      await expect(page, `${path} skal kræve login`).toHaveURL(/\/login$/);
    }
    await expect(page.getByRole("heading", { name: "Log ind" })).toBeVisible();
  });

  test("forkert adgangskode afvises med en neutral besked", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(process.env.E2E_ADMIN_EMAIL!);
    await page.getByLabel("Adgangskode").fill("forkert-adgangskode-til-test");
    await page.getByRole("button", { name: "Log ind" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText("E-mail eller adgangskode kunne ikke bekræftes.");
    await expect(page).toHaveURL(/\/login$/);
  });
});
