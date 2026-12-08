import { sql } from "drizzle-orm";
import { boolean, check, customType, foreignKey, index, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

const instant = (name: string) => timestamp(name, { withTimezone: true });
export const roles = pgEnum("user_role", ["borrower", "admin"]);
export const equipmentStatuses = pgEnum("equipment_status", ["available", "maintenance", "archived"]);
export const loanStatuses = pgEnum("loan_status", ["active", "returned"]);
export const cabinetStatuses = pgEnum("cabinet_status", ["unknown", "in_service", "out_of_service"]);
// Emner fra Pi-tjenesten, som må videresendes (services/local-api/local_api/beskeder.py).
export const observationTopics = pgEnum("observation_topic", ["kamera/resultat", "laage/status", "laas/status",
  "arduino/forbindelse", "pi/forbindelse", "status", "state", "climate", "pi/heartbeat"]);
export const eventTypes = pgEnum("event_type", ["equipment_created", "equipment_updated", "equipment_archived", "loan_created", "loan_returned",
  "user_created", "user_updated", "user_activated", "user_deactivated", "cabinet_thresholds_updated", "cabinet_climate_changed", "rfid_enrollment", "rfid_card_state", "rfid_station_token", "cabinet_access"]);

export const user = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  name: varchar({ length: 120 }).notNull(),
  email: varchar({ length: 254 }).notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  role: roles().notNull().default("borrower"),
  active: boolean().notNull().default(true),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (t) => [check("users_email_normalized", sql`${t.email} = lower(btrim(${t.email}))`)]);

export const session = pgTable("auth_sessions", {
  id: uuid().primaryKey().defaultRandom(),
  token: text().notNull().unique(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  expiresAt: instant("expires_at").notNull(),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
}, (t) => [index("auth_sessions_user_idx").on(t.userId)]);

export const account = pgTable("auth_accounts", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: instant("access_token_expires_at"),
  refreshTokenExpiresAt: instant("refresh_token_expires_at"),
  scope: text(),
  password: text(),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("auth_accounts_provider_idx").on(t.providerId, t.accountId),
  index("auth_accounts_user_idx").on(t.userId),
]);

export const verification = pgTable("auth_verifications", {
  id: uuid().primaryKey().defaultRandom(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant("expires_at").notNull(),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (t) => [index("auth_verifications_identifier_idx").on(t.identifier)]);

export const equipment = pgTable("equipment", {
  id: uuid().primaryKey().defaultRandom(),
  name: varchar({ length: 120 }).notNull(),
  description: varchar({ length: 2000 }).notNull().default(""),
  category: varchar({ length: 80 }).notNull(),
  serialNumber: varchar("serial_number", { length: 120 }).unique(),
  status: equipmentStatuses().notNull().default("available"),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (t) => [
  check("equipment_required_text", sql`btrim(${t.name}) <> '' and btrim(${t.category}) <> ''`),
  check("equipment_serial_nonempty", sql`${t.serialNumber} is null or btrim(${t.serialNumber}) <> ''`),
  index("equipment_status_name_idx").on(t.status, t.name),
]);

export const loan = pgTable("loans", {
  id: uuid().primaryKey().defaultRandom(),
  equipmentId: uuid("equipment_id").notNull().references(() => equipment.id),
  userId: uuid("user_id").notNull().references(() => user.id),
  startsAt: instant("starts_at").notNull().defaultNow(),
  dueAt: instant("due_at").notNull(),
  returnedAt: instant("returned_at"),
  status: loanStatuses().notNull().default("active"),
}, (t) => [
  uniqueIndex("loans_one_active_per_equipment").on(t.equipmentId).where(sql`${t.status} = 'active'`),
  index("loans_equipment_idx").on(t.equipmentId),
  index("loans_user_idx").on(t.userId),
  check("loans_chronology", sql`${t.dueAt} > ${t.startsAt} and (${t.returnedAt} is null or ${t.returnedAt} >= ${t.startsAt})`),
  check("loans_return_state", sql`(${t.status} = 'returned') = (${t.returnedAt} is not null)`),
]);

export const event = pgTable("events", {
  id: uuid().primaryKey().defaultRandom(),
  type: eventTypes().notNull(),
  description: varchar({ length: 300 }).notNull(),
  timestamp: instant("timestamp").notNull().defaultNow(),
  objectId: uuid("object_id").notNull(),
  userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
}, (t) => [
  index("events_timestamp_idx").on(t.timestamp),
  index("events_object_idx").on(t.objectId),
  index("events_actor_idx").on(t.userId),
]);

export const cabinet = pgTable("cabinets", {
  id: uuid().primaryKey().defaultRandom(),
  name: varchar({ length: 120 }).notNull(),
  description: varchar({ length: 2000 }).notNull().default(""),
  status: cabinetStatuses().notNull().default("unknown"),
  lastObservedAt: instant("last_observed_at"),
  esp32LockerId: varchar("esp32_locker_id", { length: 32 }).notNull().default("01"),
  climateLimits: jsonb("climate_limits").$type<import("../lib/climate.ts").ClimateLimits>(),
  climateAlert: jsonb("climate_alert").$type<import("../lib/climate.ts").ClimateAlert>(),
  // Skabsnavnet i Pi'ens HTTPS-kontrakt, fx skab1. Null betyder, at skabet ikke kan sende observationer.
  slug: varchar({ length: 32 }).unique(),
  // SHA-256 af Pi'ens bearer-token. Selve tokenet gemmes aldrig.
  ingestTokenHash: varchar("ingest_token_hash", { length: 64 }).unique(),
}, (t) => [
  check("cabinets_esp32_locker_id_format", sql`${t.esp32LockerId} ~ '^[a-z0-9_]{1,32}$'`),
  check("cabinets_slug_format", sql`${t.slug} is null or ${t.slug} ~ '^[a-z0-9_]{1,32}$'`),
  check("cabinets_token_hash_format", sql`${t.ingestTokenHash} is null or ${t.ingestTokenHash} ~ '^[0-9a-f]{64}$'`),
  check("cabinets_token_requires_slug", sql`${t.ingestTokenHash} is null or ${t.slug} is not null`),
]);

export const cabinetObservation = pgTable("cabinet_observations", {
  // Pi'ens haendelse_uuid. Primærnøglen fjerner dubletter ved gensendelse.
  id: uuid().primaryKey(),
  cabinetId: uuid("cabinet_id").notNull().references(() => cabinet.id),
  topic: observationTopics().notNull(),
  data: jsonb().notNull(),
  observedAt: instant("observed_at").notNull(),
  receivedAt: instant("received_at").notNull().defaultNow(),
}, (t) => [
  index("cabinet_observations_cabinet_time_idx").on(t.cabinetId, t.observedAt),
  index("cabinet_observations_latest_idx").on(t.cabinetId, t.topic, t.observedAt.desc(), t.receivedAt.desc(), t.id.desc()),
  index("cabinet_observations_retention_idx").on(t.topic, t.observedAt),
]);

export const rfidJobState = pgEnum("rfid_job_state", ["pending", "completed", "cancelled", "expired"]);
export const rfidTagState = pgEnum("rfid_tag_state", ["active", "quarantined", "revoked"]);

export const rfidStation = pgTable("rfid_stations", {
  id: varchar({ length: 32 }).primaryKey(),
  tokenHash: varchar("token_hash", { length: 64 }).unique(),
  auditId: uuid("audit_id").notNull().defaultRandom().unique(),
}, (t) => [
  check("rfid_station_id_format", sql`${t.id} ~ '^[A-Za-z0-9_-]{1,32}$'`),
  check("rfid_station_hash_format", sql`${t.tokenHash} ~ '^[a-f0-9]{64}$'`),
]);

export const rfidJob = pgTable("rfid_jobs", {
  id: uuid().primaryKey().defaultRandom(),
  stationId: varchar("station_id", { length: 32 }).notNull().references(() => rfidStation.id),
  userId: uuid("user_id").notNull().references(() => user.id),
  adminId: uuid("admin_id").references(() => user.id, { onDelete: "set null" }),
  state: rfidJobState().notNull().default("pending"),
  createdAt: instant("created_at").notNull().defaultNow(),
  expiresAt: instant("expires_at").notNull(),
}, (t) => [
  uniqueIndex("rfid_one_pending_per_station").on(t.stationId).where(sql`${t.state} = 'pending'`),
  uniqueIndex("rfid_one_pending_per_user").on(t.userId).where(sql`${t.state} = 'pending'`),
  index("rfid_job_user_created_idx").on(t.userId, t.createdAt),
  check("rfid_job_window", sql`${t.expiresAt} > ${t.createdAt} AND ${t.expiresAt} <= ${t.createdAt} + interval '60 seconds'`),
]);

export const rfidTag = pgTable("rfid_tags", {
  id: uuid().primaryKey().defaultRandom(),
  digest: varchar({ length: 64 }).notNull(),
  userId: uuid("user_id").notNull().references(() => user.id),
  state: rfidTagState().notNull().default("active"),
  createdAt: instant("created_at").notNull().defaultNow(),
  releasedAt: instant("released_at"),
}, (t) => [
  check("rfid_tag_digest_format", sql`${t.digest} ~ '^[a-f0-9]{64}$'`),
  check("rfid_tag_released_revoked", sql`${t.releasedAt} is null or ${t.state} = 'revoked'`),
  index("rfid_tag_user_created_idx").on(t.userId, t.createdAt),
  uniqueIndex("rfid_one_reserved_tag_per_digest").on(t.digest).where(sql`${t.releasedAt} is null`),
  uniqueIndex("rfid_one_current_tag_per_user").on(t.userId).where(sql`${t.state} <> 'revoked'`),
]);

export const rfidRejection = pgEnum("rfid_rejection", [
  "session_expired", "session_cancelled", "session_completed", "user_inactive", "card_unavailable", "user_has_card",
]);

export const rfidReceipt = pgTable("rfid_receipts", {
  scanId: varchar("scan_id", { length: 32 }).primaryKey(),
  jobId: uuid("job_id").notNull().references(() => rfidJob.id),
  uidDigest: varchar("uid_digest", { length: 64 }).notNull(),
  status: varchar({ length: 3 }).$type<"200" | "409" | "410">().notNull(),
  reason: rfidRejection(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (t) => [
  check("rfid_receipt_scan_id_format", sql`${t.scanId} ~ '^[a-f0-9]{32}$'`),
  check("rfid_receipt_digest_format", sql`${t.uidDigest} ~ '^[a-f0-9]{64}$'`),
  check("rfid_receipt_outcome", sql`
    (${t.status} = '200' AND ${t.reason} IS NULL)
    OR (${t.status} = '409' AND ${t.reason} IS NOT NULL AND ${t.reason} IN ('session_completed', 'card_unavailable', 'user_has_card'))
    OR (${t.status} = '410' AND ${t.reason} IS NOT NULL AND ${t.reason} IN ('session_expired', 'session_cancelled', 'user_inactive'))
  `),
  uniqueIndex("rfid_one_link_per_job").on(t.jobId).where(sql`${t.status} = '200'`),
  index("rfid_receipt_job_created_idx").on(t.jobId, t.createdAt),
]);

export const rfidUidConfig = pgTable("rfid_uid_config", {
  id: boolean().primaryKey().default(true),
  fingerprint: varchar({ length: 64 }).notNull(),
}, (t) => [
  check("rfid_uid_config_singleton", sql`${t.id}`),
  check("rfid_uid_config_hash_format", sql`${t.fingerprint} ~ '^[a-f0-9]{64}$'`),
]);

export const cabinetControl = pgTable("cabinet_control", {
  cabinetId: uuid("cabinet_id").primaryKey().references(() => cabinet.id),
  equipmentId: uuid("equipment_id").unique().references(() => equipment.id),
  cameraLabel: varchar("camera_label", { length: 64 }),
  state: jsonb().$type<import("../lib/cabinet-control-protocol.ts").CabinetWireState>(),
  seenAt: instant("seen_at"),
  recovery: jsonb().$type<import("../lib/cabinet-control-protocol.ts").RecoveryCommand>(),
  recoveryUntil: instant("recovery_until"),
}, (t) => [
  check("cabinet_control_assignment", sql`(${t.equipmentId} is null) = (${t.cameraLabel} is null)`),
]);

export const cabinetAccess = pgTable("cabinet_access", {
  id: varchar({ length: 32 }).primaryKey(),
  cabinetId: uuid("cabinet_id").notNull().references(() => cabinet.id),
  bootId: varchar("boot_id", { length: 32 }).notNull(),
  requestId: varchar("request_id", { length: 32 }).notNull(),
  equipmentId: uuid("equipment_id").references(() => equipment.id),
  userId: uuid("user_id").references(() => user.id),
  digest: varchar({ length: 64 }).notNull(),
  action: varchar({ length: 8 }).$type<"loan" | "return">(),
  cameraLabel: varchar("camera_label", { length: 64 }),
  status: varchar({ length: 12 }).$type<"denied" | "open" | "finished" | "abandoned">().notNull(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("cabinet_access_request").on(t.cabinetId, t.bootId, t.requestId),
  uniqueIndex("cabinet_access_open").on(t.cabinetId).where(sql`${t.status} = 'open'`),
  check("cabinet_access_status", sql`${t.status} in ('denied', 'open', 'finished', 'abandoned')`),
  check("cabinet_access_action", sql`${t.action} in ('loan', 'return')`),
]);

export const cabinetJournal = pgTable("cabinet_journal", {
  cabinetId: uuid("cabinet_id").notNull().references(() => cabinet.id),
  eventId: varchar("event_id", { length: 32 }).notNull(),
  kind: varchar({ length: 32 }).notNull(),
  sessionId: varchar("session_id", { length: 32 }).notNull(),
  data: jsonb().$type<Omit<import("../lib/cabinet-control-protocol.ts").CabinetJournalEvent, "uid">>().notNull(),
  fingerprint: varchar({ length: 64 }).notNull(),
  needsReview: boolean("needs_review").notNull().default(false),
  confirmed: boolean().notNull().default(false),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("cabinet_journal_event").on(t.cabinetId, t.eventId),
  index("cabinet_journal_session").on(t.cabinetId, t.sessionId),
  index("cabinet_journal_review").on(t.cabinetId).where(sql`${t.needsReview}`),
]);

export const cabinetCapture = pgTable("cabinet_captures", {
  id: varchar({ length: 32 }).primaryKey(),
  sessionId: varchar("session_id", { length: 32 }).notNull().references(() => cabinetAccess.id),
  outcome: varchar({ length: 12 }).$type<"accepted" | "wrong_item" | "uncertain" | "error">().notNull(),
  frame: varchar({ length: 36 }).notNull(),
}, (t) => [
  check("cabinet_capture_outcome", sql`${t.outcome} in ('accepted', 'wrong_item', 'uncertain', 'error')`),
]);

const jpegBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const trainingSession = pgTable("training_sessions", {
  id: uuid().primaryKey().defaultRandom(),
  cabinetId: uuid("cabinet_id").notNull().references(() => cabinet.id),
  label: varchar({ length: 64 }).notNull(),
  createdBy: uuid("created_by").notNull().references(() => user.id),
  createdAt: instant("created_at").notNull().defaultNow(),
  completedAt: instant("completed_at"),
}, (t) => [
  check("training_session_label", sql`${t.label} ~ '^[a-z0-9][a-z0-9_-]{0,63}$'`),
  unique("training_session_scope").on(t.id, t.cabinetId),
  index("training_session_cabinet").on(t.cabinetId, t.createdAt),
]);

export const trainingPhoto = pgTable("training_photos", {
  id: uuid().primaryKey(),
  sessionId: uuid("session_id").notNull(),
  cabinetId: uuid("cabinet_id").notNull().references(() => cabinet.id),
  status: varchar({ length: 12 }).$type<"pending" | "ready" | "saved" | "failed" | "discarded">().notNull(),
  requestedAt: instant("requested_at").notNull().defaultNow(),
  expiresAt: instant("expires_at").notNull(),
  capturedAt: instant("captured_at"),
  failure: varchar({ length: 20 }).$type<"busy" | "camera" | "storage" | "timeout" | "invalid">(),
  uploadHash: varchar("upload_hash", { length: 64 }),
  jpeg: jpegBytes(),
}, (t) => [
  foreignKey({ name: "training_photo_scope", columns: [t.sessionId, t.cabinetId],
    foreignColumns: [trainingSession.id, trainingSession.cabinetId] }).onDelete("cascade"),
  index("training_photo_session").on(t.sessionId, t.requestedAt),
  uniqueIndex("training_photo_active").on(t.cabinetId).where(sql`${t.status} in ('pending', 'ready')`),
  check("training_photo_chronology", sql`${t.expiresAt} > ${t.requestedAt}
    and ((${t.status} in ('ready', 'saved')) = (${t.capturedAt} is not null))`),
  check("training_photo_status", sql`${t.status} in ('pending', 'ready', 'saved', 'failed', 'discarded')`),
  check("training_photo_bytes", sql`(${t.status} in ('ready', 'saved')) = (${t.jpeg} is not null)
    and (${t.jpeg} is null or octet_length(${t.jpeg}) between 1 and 1048576)`),
]);
