import { z } from "zod";

export const wireId = z.string().regex(/^[0-9a-f]{32}$/);
const optionalId = z.union([wireId, z.literal("")]);
const uid = z.string().regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){3}(?:(?::[0-9A-F]{2}){3}){0,2}$/);
const uint32 = z.number().int().min(0).max(0xffffffff);
const header = z.object({ schema: z.literal(3), locker_id: z.string().regex(/^[a-z0-9_]{1,32}$/), boot_id: wireId });
export const cabinetWireState = header.extend({
  phase: z.enum(["idle", "waiting_for_open", "open", "settling", "awaiting_capture", "awaiting_result", "recovery"]),
  session_id: optionalId, recovery_id: optionalId, capture_id: optionalId, pending_request_id: optionalId,
  journal_count: z.number().int().min(0).max(64), door_known: z.boolean(), door_closed: z.boolean(),
  lock_ready: z.boolean(), storage_ok: z.boolean(), simulated: z.boolean(), light_on: z.boolean(), uptime_ms: uint32,
}).strict();
export type CabinetWireState = z.infer<typeof cabinetWireState>;
export const journalEvent = header.extend({
  event_id: wireId, sequence: uint32.min(1), uptime_ms: uint32,
  type: z.enum(["door_opened", "door_closed", "unlock_authorized", "unlock_failed", "session_unused",
    "capture_planned", "capture_timeout", "result_timeout", "capture_failed", "session_confirmed", "recovery_resolved"]),
  detail: z.string().max(64), session_id: optionalId, request_id: optionalId, capture_id: optionalId,
  uid: z.union([uid, z.literal("")]), door_closed: z.boolean(), simulated: z.boolean(),
}).strict();
export type CabinetJournalEvent = z.infer<typeof journalEvent>;
export const outcome = z.enum(["accepted", "wrong_item", "uncertain", "error"]);
export const cabinetCommand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sync"), state: cabinetWireState }).strict(),
  z.object({ kind: z.literal("access"), state: cabinetWireState,
    camera_labels: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(32),
    request: header.extend({ request_id: wireId, uid, simulated: z.boolean(), timeout_ms: z.literal(10000) }).strict(),
  }).strict(),
  z.object({ kind: z.literal("journal"), event: journalEvent }).strict(),
  z.object({ kind: z.literal("plan"), state: cabinetWireState }).strict(),
  z.object({ kind: z.literal("capture"), state: cabinetWireState, result: z.object({
    capture_id: wireId, outcome, frame: z.string().regex(/^[0-9a-f]{32}\.jpg$/),
  }).strict() }).strict(),
]);

export type CabinetCommand = z.infer<typeof cabinetCommand>;
export type RecoveryCommand = Pick<CabinetWireState, "schema" | "locker_id" | "boot_id" | "session_id" | "recovery_id"> & {
  confirmed: true;
};
