import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, describe } from "vitest";
import { connectDatabase } from "../db/client";
import { cabinet, cabinetAccess, equipment, user } from "../db/schema";
import { changeTraining, datasetRows, getTrainingImage, nextTrainingJob, receiveTrainingPhoto, TrainingConflict, TrainingNotFound } from "../lib/training";

const ownerUrl = process.env.TEST_TRAINING_OWNER_URL;
const appUrl = process.env.TEST_TRAINING_APP_URL;
describe.skipIf(!ownerUrl || !appUrl)("træningsflow mod isoleret PostgreSQL", () => {
  const owner = ownerUrl ? connectDatabase(ownerUrl) : null;
  const app = appUrl ? connectDatabase(appUrl) : null;
  let id: string;
  let other: string;
  let admin: string;
  let borrower: string;
  const now = new Date();
  const run = (input: Parameters<typeof changeTraining>[2], at = now) => changeTraining(app!.db, admin, input, at);
  const jpeg = () => sharp({ create: { width: 40, height: 40, channels: 3, background: "red" } }).jpeg().toBuffer();
  beforeAll(async () => {
    if (await owner!.db.$count(user)) throw new Error("Kræver tom træningsdatabase");
    const actors = await owner!.db.insert(user).values([{ name: "Test", email: "train-admin@example.test", role: "admin" },
      { name: "Låner", email: "train-borrower@example.test", role: "borrower" }]).returning({ id: user.id });
    [admin, borrower] = actors.map((value) => value.id);
    const cabinets = await owner!.db.insert(cabinet).values([
      { slug: "test1", name: "Test 1", ingestTokenHash: "1".repeat(64) },
      { slug: "test2", name: "Test 2", ingestTokenHash: "2".repeat(64) },
    ]).returning({ id: cabinet.id });
    [id, other] = cabinets.map((value) => value.id);
  });
  afterAll(async () => { await Promise.all([owner?.close(), app?.close()]); });

  it("binder job til skabets token, stopper dubletter og eksporterer kun afsluttede sessioner", async () => {
    const sessionId = (await run({ action: "start", cabinetId: id, label: "tom" })).id;
    const photoId = randomUUID();
    await Promise.all([run({ action: "capture", sessionId, photoId }), run({ action: "capture", sessionId, photoId })]);
    await expect(run({ action: "capture", sessionId, photoId: randomUUID() })).rejects.toBeInstanceOf(TrainingConflict);
    await expect(nextTrainingJob(app!.db, other, now)).resolves.toBeUndefined();
    await expect(nextTrainingJob(app!.db, id, now)).resolves.toMatchObject({ id: photoId });
    const data = { bytes: await jpeg(), capturedAt: now };
    await expect(receiveTrainingPhoto(app!.db, other, photoId, data, now)).rejects.toBeInstanceOf(TrainingNotFound);
    await expect(receiveTrainingPhoto(app!.db, id, photoId, data, now)).resolves.toBe("ready");
    await expect(receiveTrainingPhoto(app!.db, id, photoId, data, now)).resolves.toBe("duplicate");
    await expect(getTrainingImage(app!.db, photoId, now)).resolves.toBeInstanceOf(Buffer);
    await expect(run({ action: "complete", sessionId })).rejects.toBeInstanceOf(TrainingConflict);
    await run({ action: "save", photoId });
    await expect(datasetRows(app!.db, id)).resolves.toEqual([]);
    await run({ action: "complete", sessionId });
    await expect(datasetRows(app!.db, id)).resolves.toMatchObject([{ id: photoId, label: "tom", sessionId }]);
    await run({ action: "discard", photoId });
    await expect(getTrainingImage(app!.db, photoId, now)).resolves.toBeUndefined();
    await run({ action: "removeSession", sessionId });
  });

  it("afviser udløbne jobs, men accepterer optagelse og upload med en åben adgangssession", async () => {
    const sessionId = (await run({ action: "start", cabinetId: id, label: "usb_stik" })).id;
    const expired = randomUUID();
    await run({ action: "capture", sessionId, photoId: expired });
    const later = new Date(now.getTime() + 31_000);
    await expect(nextTrainingJob(app!.db, id, later)).resolves.toBeUndefined();
    await expect(receiveTrainingPhoto(app!.db, id, expired, { error: "camera" }, later)).rejects.toBeInstanceOf(TrainingConflict);
    const active = randomUUID();
    const [item] = await owner!.db.insert(equipment).values({ name: "Test", category: "Sæt" }).returning();
    await owner!.db.insert(cabinetAccess).values({ id: "a".repeat(32), cabinetId: id, equipmentId: item.id,
      userId: borrower, requestId: "b".repeat(32), bootId: "c".repeat(32), action: "loan", status: "open", digest: "d".repeat(64) });
    await run({ action: "capture", sessionId, photoId: active }, later);
    await expect(nextTrainingJob(app!.db, id, later)).resolves.toMatchObject({ id: active });
    await expect(receiveTrainingPhoto(app!.db, id, active, { bytes: await jpeg(), capturedAt: later }, later)).resolves.toBe("ready");
    await expect(getTrainingImage(app!.db, active, later)).resolves.toBeInstanceOf(Buffer);
  });
});
