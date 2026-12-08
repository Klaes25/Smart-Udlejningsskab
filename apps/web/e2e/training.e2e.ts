import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";

const admin = "/api/admin/ai-traening";
const pi = "/api/pi/ai-traening";

test("admin indsamler et simuleret kamera-datasæt og henter en ZIP uden sessionslæk", async ({ browser, request }, info) => {
  test.setTimeout(110_000);
  const adminContext = await browser.newContext({ storageState: "test-results/admin.json", acceptDownloads: true });
  const page = await adminContext.newPage();
  const piAuth = { Authorization: `Bearer ${process.env.E2E_CABINET_TOKEN}` };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  let samples = 0;
  async function simulatePhoto() {
    await expect.poll(async () => (await request.get(pi, { headers: piAuth })).status()).toBe(200);
    const job = await (await request.get(pi, { headers: piAuth })).json() as { id: string };
    const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3,
      background: { r: samples++ * 24, g: 35, b: 80 } } }).jpeg().toBuffer();
    const options = { headers: { ...piAuth, "Content-Type": "image/jpeg", "X-Captured-At": new Date().toISOString() }, data: jpeg };
    expect((await request.post(`${pi}?id=${job.id}`, options)).status()).toBe(204);
    expect((await request.post(`${pi}?id=${job.id}`, options)).status()).toBe(204);
    const image = page.getByRole("img", { name: "Forhåndsvisning af træningsfoto" });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);
    return job.id;
  }

  expect((await request.get(admin)).status()).toBe(403);
  expect((await request.get(`${admin}?cabinet=${randomUUID()}&export=raw`)).status()).toBe(403);
  expect((await request.get(pi)).status()).toBe(401);
  expect((await request.get(pi, { headers: { Authorization: `Bearer ${process.env.E2E_RFID_TOKEN}` } })).status()).toBe(401);

  await page.goto("/admin");
  await page.getByRole("link", { name: "AI-træning" }).click();
  await expect(page.getByRole("heading", { name: "AI-træning" })).toBeVisible();
  const forbidden = await adminContext.request.post(admin, {
    headers: { Origin: "https://example.test" }, data: { action: "discard", photoId: randomUUID() },
  });
  expect(forbidden.status()).toBe(403);
  await expect(button("Hent datasæt som ZIP")).toBeDisabled();
  await expect(button("Hent gemte billeder som ZIP")).toBeDisabled();

  for (const [label, iteration] of ["tom", "usb_stik"].flatMap((label) => [0, 1, 2].map((i) => [label, i] as const))) {
    const item = page.getByLabel("Varetype");
    if (label === "usb_stik" && iteration === 0) {
      await item.selectOption(":new");
      await page.getByLabel("AI-klasse").fill("usb_stik");
    } else await item.selectOption(label);
    await button("Start session").click();
    if (label === "tom" && iteration === 0) {
      await button("Tag træningsfoto").click();
      await expect.poll(async () => (await request.get(pi, { headers: piAuth })).status()).toBe(200);
      const busyJob = await (await request.get(pi, { headers: piAuth })).json() as { id: string };
      expect((await request.post(`${pi}?id=${busyJob.id}`, { headers: piAuth, data: { error: "busy" } })).status()).toBe(204);
      await expect(page.getByText("Kameraet er optaget af afleveringskontrol. Prøv igen om lidt.")).toBeVisible();
    }
    await button("Tag træningsfoto").click();
    const first = await simulatePhoto();
    const privateImage = await adminContext.request.get(`${admin}?photo=${first}`);
    expect(privateImage.headers()["cache-control"]).toBe("private, no-store");
    expect((await request.get(`${admin}?photo=${first}`)).status()).toBe(403);

    if (label === "tom" && iteration === 0) {
      await button("Tag om").click();
      const retake = await simulatePhoto();
      expect(retake).not.toBe(first);
      expect((await adminContext.request.get(`${admin}?photo=${first}`)).status()).toBe(404);
      await button("Slet").click();
      await button("Tag træningsfoto").click();
      await simulatePhoto();
    }
    await button("Gem").click();
    await expect(page.getByRole("link", { name: /Gemt foto/ })).toBeVisible();
    if (label === "tom" && iteration === 0) {
      await button("Tag træningsfoto").click();
      const preview = await simulatePhoto();
      const [raw] = await Promise.all([page.waitForEvent("download"), button("Hent gemte billeder som ZIP").click()]);
      expect(raw.suggestedFilename()).toBe("udlaansskab-billeder.zip");
      const rawPath = info.outputPath("billeder-uden-split.zip");
      await raw.saveAs(rawPath);
      const rawFiles = unzipSync(await readFile(rawPath));
      const rawImages = Object.keys(rawFiles).filter((entry) => entry.endsWith(".jpg"));
      expect(rawImages).toHaveLength(1);
      expect(rawImages[0]).toMatch(/^billeder\/tom\//);
      expect(rawImages[0]).not.toContain(preview);
      await button("Slet").click();
    }
    await button("Afslut session").click();
    await expect(button("Tag træningsfoto")).toHaveCount(0);
  }

  const [download] = await Promise.all([page.waitForEvent("download"), button("Hent datasæt som ZIP").click()]);
  const path = info.outputPath("simuleret-dataset.zip");
  await download.saveAs(path);
  const files = unzipSync(await readFile(path));
  const manifest = JSON.parse(strFromU8(files["manifest.json"])) as { images: { file: string; sessionId: string }[] };
  expect(manifest.images).toHaveLength(6);
  expect(new Set(manifest.images.map((item) => item.sessionId)).size).toBe(6);
  for (const split of ["train", "val", "test"]) {
    for (const label of ["tom", "usb_stik"]) {
      expect(Object.keys(files).filter((key) => key.startsWith(`dataset/${split}/${label}/`))).toHaveLength(1);
    }
  }
  await adminContext.close();
});
