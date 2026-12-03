CREATE TYPE "public"."rfid_job_state" AS ENUM('pending', 'completed', 'cancelled', 'expired');--> statement-breakpoint
CREATE TYPE "public"."rfid_rejection" AS ENUM('session_expired', 'session_cancelled', 'session_completed', 'user_inactive', 'card_unavailable', 'user_has_card');--> statement-breakpoint
CREATE TYPE "public"."rfid_tag_state" AS ENUM('active', 'quarantined', 'revoked');--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'rfid_enrollment';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'rfid_card_state';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'rfid_station_token';--> statement-breakpoint
CREATE TABLE "rfid_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" varchar(32) NOT NULL,
	"user_id" uuid NOT NULL,
	"admin_id" uuid,
	"state" "rfid_job_state" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rfid_job_window" CHECK ("rfid_jobs"."expires_at" > "rfid_jobs"."created_at" AND "rfid_jobs"."expires_at" <= "rfid_jobs"."created_at" + interval '60 seconds')
);
--> statement-breakpoint
CREATE TABLE "rfid_receipts" (
	"scan_id" varchar(32) PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"uid_digest" varchar(64) NOT NULL,
	"status" varchar(3) NOT NULL,
	"reason" "rfid_rejection",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfid_receipt_scan_id_format" CHECK ("rfid_receipts"."scan_id" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "rfid_receipt_digest_format" CHECK ("rfid_receipts"."uid_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "rfid_receipt_outcome" CHECK (
    ("rfid_receipts"."status" = '200' AND "rfid_receipts"."reason" IS NULL)
    OR ("rfid_receipts"."status" = '409' AND "rfid_receipts"."reason" IS NOT NULL AND "rfid_receipts"."reason" IN ('session_completed', 'card_unavailable', 'user_has_card'))
    OR ("rfid_receipts"."status" = '410' AND "rfid_receipts"."reason" IS NOT NULL AND "rfid_receipts"."reason" IN ('session_expired', 'session_cancelled', 'user_inactive'))
  )
);
--> statement-breakpoint
CREATE TABLE "rfid_stations" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"token_hash" varchar(64),
	"audit_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "rfid_stations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "rfid_stations_audit_id_unique" UNIQUE("audit_id"),
	CONSTRAINT "rfid_station_id_format" CHECK ("rfid_stations"."id" ~ '^[A-Za-z0-9_-]{1,32}$'),
	CONSTRAINT "rfid_station_hash_format" CHECK ("rfid_stations"."token_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "rfid_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"digest" varchar(64) NOT NULL,
	"user_id" uuid NOT NULL,
	"state" "rfid_tag_state" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfid_tags_digest_unique" UNIQUE("digest"),
	CONSTRAINT "rfid_tag_digest_format" CHECK ("rfid_tags"."digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "rfid_uid_config" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	CONSTRAINT "rfid_uid_config_singleton" CHECK ("rfid_uid_config"."id"),
	CONSTRAINT "rfid_uid_config_hash_format" CHECK ("rfid_uid_config"."fingerprint" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_station_id_rfid_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."rfid_stations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_receipts" ADD CONSTRAINT "rfid_receipts_job_id_rfid_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."rfid_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_pending_per_station" ON "rfid_jobs" USING btree ("station_id") WHERE "rfid_jobs"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_pending_per_user" ON "rfid_jobs" USING btree ("user_id") WHERE "rfid_jobs"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "rfid_job_user_created_idx" ON "rfid_jobs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_link_per_job" ON "rfid_receipts" USING btree ("job_id") WHERE "rfid_receipts"."status" = '200';--> statement-breakpoint
CREATE INDEX "rfid_receipt_job_created_idx" ON "rfid_receipts" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "rfid_tag_user_created_idx" ON "rfid_tags" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_current_tag_per_user" ON "rfid_tags" USING btree ("user_id") WHERE "rfid_tags"."state" <> 'revoked';--> statement-breakpoint
GRANT SELECT (id, token_hash) ON rfid_stations TO skab_app;
--> statement-breakpoint
GRANT SELECT ON rfid_jobs, rfid_tags, rfid_receipts, rfid_uid_config TO skab_app;
--> statement-breakpoint
GRANT INSERT (station_id, user_id, admin_id, created_at, expires_at), UPDATE (state) ON rfid_jobs TO skab_app;
--> statement-breakpoint
GRANT INSERT (digest, user_id), UPDATE (state) ON rfid_tags TO skab_app;
--> statement-breakpoint
GRANT INSERT (scan_id, job_id, uid_digest, status, reason) ON rfid_receipts TO skab_app;
--> statement-breakpoint
GRANT INSERT (fingerprint) ON rfid_uid_config TO skab_app;
--> statement-breakpoint
CREATE FUNCTION prevent_rfid_receipt_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'RFID scan receipts are immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER rfid_receipts_immutable BEFORE UPDATE OR DELETE ON rfid_receipts
FOR EACH ROW EXECUTE FUNCTION prevent_rfid_receipt_mutation();
--> statement-breakpoint
CREATE FUNCTION enforce_rfid_job_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'pending' AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'A finished RFID session cannot change state' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER rfid_jobs_terminal BEFORE UPDATE OF state ON rfid_jobs
FOR EACH ROW EXECUTE FUNCTION enforce_rfid_job_transition();
--> statement-breakpoint
CREATE FUNCTION enforce_rfid_card_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.digest IS DISTINCT FROM OLD.digest
    OR (NEW.state IS DISTINCT FROM OLD.state AND (OLD.state = 'revoked' OR NEW.state = 'active')) THEN
    RAISE EXCEPTION 'RFID card ownership and inactive history are permanent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER rfid_tags_history BEFORE UPDATE ON rfid_tags
FOR EACH ROW EXECUTE FUNCTION enforce_rfid_card_transition();
