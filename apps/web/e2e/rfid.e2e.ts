import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";

test("administrerer og genregistrerer en tilbagekaldt RFID-brik i testtilstand", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(process.env.E2E_ADMIN_EMAIL!);
  await page.getByLabel("Adgangskode").fill(process.env.E2E_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Log ind" }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/brugere");
  const create = page.locator("form").filter({ has: page.getByRole("button", { name: "Opret låner" }) });
  await create.getByLabel("Navn").fill("RFID-testlåner");
  await create.getByLabel("E-mail").fill("e2e-rfid@example.test");
  await create.getByLabel("Adgangskode").fill(randomBytes(18).toString("base64url"));
  await create.getByRole("button", { name: "Opret låner" }).click();
  await page.getByRole("link", { name: "RFID-testlåner" }).click();
  await page.getByRole("link", { name: "Administrér nøglebrik" }).click();

  const station = "e2e-enroller";
  const headers = { Authorization: `Bearer ${process.env.E2E_RFID_TOKEN}` };
  async function enroll() {
    await page.getByLabel("RFID-station").selectOption(station);
    await page.getByRole("button", { name: "Start brikregistrering" }).click();
    await expect(page.getByText("Afventer scanning")).toBeVisible();
    const pending = await page.request.get(`/api/rfid/stations/${station}/pending`, { headers });
    expect(pending.status()).toBe(200);
    const { session_id } = await pending.json() as { session_id: string };
    const scan_id = randomBytes(16).toString("hex");
    const response = await page.request.post(`/api/rfid/enrollment-sessions/${session_id}/scan`, {
      headers: { ...headers, "Idempotency-Key": scan_id },
      data: { session_id, scan_id, station_id: station, uid: "11:22:33:44" },
    });
    return response.status();
  }

  async function revoke() {
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Tilbagekald", exact: true }).click();
    await expect(page.getByText("Tilbagekaldt", { exact: true })).toBeVisible();
  }

  expect(await enroll()).toBe(200);
  await expect(page.getByText("Aktiv", { exact: true })).toBeVisible();
  await revoke();
  const reactivate = page.getByRole("button", { name: "Genaktivér" });
  const release = page.getByRole("button", { name: "Genregistrér" });
  if (process.env.RFID_TEST_MODE !== "true") {
    await expect(reactivate).toHaveCount(0);
    await expect(release).toHaveCount(0);
    expect(await enroll()).toBe(409);
    await expect(page.getByText("Tilbagekaldt", { exact: true })).toBeVisible();
    return;
  }

  await reactivate.click();
  await expect(page.getByText("Aktiv", { exact: true })).toBeVisible();
  await revoke();
  page.once("dialog", (dialog) => dialog.accept());
  await release.click();
  await expect(page.getByText("Frigivet", { exact: true })).toBeVisible();
  await expect(release).toHaveCount(0);
  expect(await enroll()).toBe(200);
  await expect(page.getByText("Aktiv", { exact: true })).toBeVisible();
  await expect(page.getByText("Frigivet", { exact: true })).toBeVisible();
});
