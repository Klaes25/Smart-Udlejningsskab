import { createHash, createHmac } from "node:crypto";
import { z } from "zod";

export const stationIdInput = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
export const sessionIdInput = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const storedJobIdInput = z.uuid().regex(/^[a-f0-9-]+$/);

export const stationScanInput = z.strictObject({
  station_id: stationIdInput,
  session_id: sessionIdInput,
  scan_id: z.string().regex(/^[a-f0-9]{32}$/),
  uid: z.string().regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){3}(?:(?::[0-9A-F]{2}){3}){0,2}$/),
});

export type StationScan = z.infer<typeof stationScanInput>;

export function rfidUidKey() {
  const key = process.env.RFID_UID_SECRET;
  if (!key || key.length < 32) throw new Error("RFID-nøglen er ikke konfigureret.");
  return key;
}

export function digestUid(uid: string, key: string) {
  return createHmac("sha256", key).update("skab-rfid-v1:").update(uid).digest("hex");
}

export function stationTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function uidKeyFingerprint(key: string) {
  return createHmac("sha256", key).update("skab-rfid-v1:key-verification").digest("hex");
}
