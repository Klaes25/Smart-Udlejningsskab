import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import sharp from "sharp";
import { z } from "zod";

export const photoLimit = 1024 * 1024;
export const datasetLimit = 64 * photoLimit;
export const labelSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
  .refine((value) => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value));
export const uuidSchema = z.uuid();
export const adminTrainingAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), cabinetId: uuidSchema, label: labelSchema }),
  z.strictObject({ action: z.enum(["complete", "removeSession"]), sessionId: uuidSchema }),
  z.strictObject({ action: z.literal("capture"), sessionId: uuidSchema, photoId: uuidSchema }),
  z.strictObject({ action: z.enum(["save", "discard"]), photoId: uuidSchema }),
]);

export function sha(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

export async function normalizeJpeg(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes.length > photoLimit || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) {
    throw new Error("Ikke et gyldigt JPEG-billede");
  }
  const input = sharp(bytes, { limitInputPixels: 2_000_000, failOn: "warning" });
  if ((await input.metadata()).format !== "jpeg") throw new Error("Kun JPEG");
  const clean = await input.rotate().toColourspace("srgb").jpeg({ quality: 88 }).toBuffer();
  if (clean.length > photoLimit) throw new Error("JPEG-billede for stort");
  return clean;
}

type Split = "train" | "val" | "test";
type Session = { id: string; label: string };
export class DatasetNotReady extends Error {}

export function splitSessions(sessions: Session[]) {
  const groups = new Map<string, string[]>();
  for (const { id, label } of sessions) {
    labelSchema.parse(label);
    uuidSchema.parse(id);
    const group = groups.get(label) ?? [];
    group.push(id);
    groups.set(label, group);
  }
  if (groups.size < 2 || !groups.has("tom")) throw new DatasetNotReady("Gem billeder af tomt skab og mindst én varetype.");
  const insufficient = [...groups].filter(([, ids]) => ids.length < 3).map(([label]) => label).sort();
  if (insufficient.length) throw new DatasetNotReady(`Afslut mindst tre sessioner med gemte billeder for: ${insufficient.join(", ")}.`);
  const result = new Map<string, Split>();
  for (const ids of groups.values()) {
    ids.sort((a, b) => sha(a).localeCompare(sha(b), "en"));
    const holdout = Math.max(1, Math.floor(ids.length * 0.15));
    ids.forEach((id, i) => result.set(id, i < holdout ? "test" : i < holdout * 2 ? "val" : "train"));
  }
  return result;
}

export type ExportPhoto = { id: string; sessionId: string; label: string; capturedAt: Date | null; jpeg: Buffer | null };

export type ExportMode = "split" | "raw";

export function exportDataset(cabinetId: string, rows: ExportPhoto[], mode: ExportMode = "split") {
  if (mode === "raw" && rows.length === 0) throw new DatasetNotReady("Gem mindst ét billede før eksport.");
  const sessions = new Map(rows.map((row) => [row.sessionId, { id: row.sessionId, label: row.label }]));
  const splits = mode === "split" ? splitSessions([...sessions.values()]) : null;
  const entries: Record<string, Uint8Array> = {};
  const images = rows.sort((a, b) => a.id.localeCompare(b.id, "en")).map((row) => {
    const split = splits?.get(row.sessionId);
    uuidSchema.parse(row.id);
    uuidSchema.parse(row.sessionId);
    labelSchema.parse(row.label);
    if (!row.jpeg || (mode === "split" && !split)) throw new Error("Billedet mangler");
    const file = mode === "raw" ? `billeder/${row.label}/${row.sessionId}/${row.id}.jpg`
      : `dataset/${split}/${row.label}/${row.id}.jpg`;
    entries[file] = row.jpeg;
    return { file, label: row.label, sessionId: row.sessionId, capturedAt: row.capturedAt };
  });
  entries["manifest.json"] = strToU8(JSON.stringify({ version: 1, ...(mode === "raw" ? { mode } : {}), cabinetId, images }, null, 2));
  return zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) });
}
