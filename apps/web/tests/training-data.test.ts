import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { exportDataset, labelSchema, normalizeJpeg, splitSessions } from "../lib/training-data";

const fixture = () => sharp({ create: { width: 64, height: 48, channels: 3, background: "blue" } }).jpeg().toBuffer();

describe("datasæt til TensorFlow", () => {
  it("validerer og genkoder JPEG og afviser falske, store og afkortede billeder", async () => {
    const jpeg = await fixture();
    const clean = await normalizeJpeg(jpeg);
    expect((await sharp(clean).metadata()).format).toBe("jpeg");
    await expect(normalizeJpeg(jpeg.subarray(0, 20))).rejects.toThrow();
    await expect(normalizeJpeg(new Uint8Array(1024 * 1024 + 1))).rejects.toThrow();
    await expect(normalizeJpeg(await sharp(jpeg).png().toBuffer())).rejects.toThrow();
    expect(labelSchema.safeParse("../other").success).toBe(false);
  });

  it("placerer hver session i ét split med samme klasser og reproducerbar filtrering", async () => {
    const sessions = ["tom", "usb_stik"].flatMap((label) => Array.from({ length: 5 }, () => ({ id: randomUUID(), label })));
    const assignment = splitSessions(sessions);
    expect([...splitSessions([...sessions].reverse())].sort()).toEqual([...assignment].sort());
    const jpeg = await fixture();
    const rows = sessions.flatMap((session) => Array.from({ length: 2 }, () => ({
      id: randomUUID(), sessionId: session.id, label: session.label, jpeg, capturedAt: new Date("2026-12-08T10:00:00Z"),
    })));
    const zip = exportDataset(randomUUID(), rows);
    const files = unzipSync(zip);
    const manifest = JSON.parse(strFromU8(files["manifest.json"])) as { images: { file: string; sessionId: string }[] };
    expect(manifest.images).toHaveLength(20);
    for (const [id, split] of assignment) {
      const sessionPhotos = manifest.images.filter((p) => p.sessionId === id);
      expect(sessionPhotos).toHaveLength(2);
      for (const photo of sessionPhotos) {
        expect(photo.file.startsWith(`dataset/${split}/`)).toBe(true);
        expect(Buffer.from(files[photo.file])).toEqual(jpeg);
      }
    }
    for (const split of ["train", "val", "test"]) {
      expect([...new Set(Object.keys(files).filter((f) => f.startsWith(`dataset/${split}/`)).map((f) => f.split("/")[2]))].sort())
        .toEqual(["tom", "usb_stik"]);
    }
  });

  it("eksporterer en enkelt opsamling uden at fremstille et opdelt datasæt", async () => {
    const row = { id: randomUUID(), sessionId: randomUUID(), label: "keypad", jpeg: await fixture(), capturedAt: null };
    const cabinetId = randomUUID();
    const files = unzipSync(exportDataset(cabinetId, [row], "raw"));
    const path = `billeder/keypad/${row.sessionId}/${row.id}.jpg`;
    expect(Object.keys(files).sort()).toEqual([path, "manifest.json"]);
    expect(Buffer.from(files[path])).toEqual(row.jpeg);
    expect(JSON.parse(strFromU8(files["manifest.json"]))).toMatchObject({
      mode: "raw", cabinetId, images: [{ file: path, sessionId: row.sessionId, label: "keypad" }],
    });
    expect(() => exportDataset(cabinetId, [], "raw")).toThrow("Gem mindst ét billede");
    expect(() => exportDataset(cabinetId, [{ ...row, label: "../escape" }], "raw")).toThrow();
  });

  it("afviser datasæt, der ikke har nok uafhængige sessioner til hver klasse", () => {
    expect(() => splitSessions([{ id: randomUUID(), label: "tom" }])).toThrow("mindst én varetype");
    expect(() => splitSessions(["tom", "usb_stik"].map((label) => ({ id: randomUUID(), label })))).toThrow("mindst tre sessioner");
  });
});
