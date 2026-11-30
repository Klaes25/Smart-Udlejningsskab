CREATE TYPE "public"."rfid_job_state" AS ENUM('pending', 'linked', 'rejected', 'cancelled', 'expired');--> statement-breakpoint
CREATE TYPE "public"."rfid_tag_state" AS ENUM('active', 'quarantined', 'revoked');--> statement-breakpoint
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
	CONSTRAINT "rfid_receipts_job_id_unique" UNIQUE("job_id"),
	CONSTRAINT "rfid_receipt_status" CHECK ("rfid_receipts"."status" in ('200', '409', '410'))
);
--> statement-breakpoint
CREATE TABLE "rfid_stations" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"token_hash" varchar(64),
	CONSTRAINT "rfid_stations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "rfid_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"digest" varchar(64) NOT NULL,
	"user_id" uuid NOT NULL,
	"state" "rfid_tag_state" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfid_tags_digest_unique" UNIQUE("digest")
);
--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_station_id_rfid_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."rfid_stations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_jobs" ADD CONSTRAINT "rfid_jobs_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_receipts" ADD CONSTRAINT "rfid_receipts_job_id_rfid_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."rfid_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_pending_per_station" ON "rfid_jobs" USING btree ("station_id") WHERE "rfid_jobs"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_current_tag_per_user" ON "rfid_tags" USING btree ("user_id") WHERE "rfid_tags"."state" <> 'revoked';
--> statement-breakpoint
GRANT SELECT ON rfid_stations, rfid_jobs, rfid_tags, rfid_receipts TO skab_app;
--> statement-breakpoint
GRANT INSERT (station_id, user_id, admin_id, created_at, expires_at), UPDATE (state) ON rfid_jobs TO skab_app;
--> statement-breakpoint
GRANT INSERT (digest, user_id), UPDATE (state) ON rfid_tags TO skab_app;
--> statement-breakpoint
GRANT INSERT (scan_id, job_id, uid_digest, status) ON rfid_receipts TO skab_app;
