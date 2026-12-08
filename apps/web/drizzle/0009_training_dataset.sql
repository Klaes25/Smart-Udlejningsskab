CREATE TABLE "training_photos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"cabinet_id" uuid NOT NULL,
	"status" varchar(12) NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"captured_at" timestamp with time zone,
	"failure" varchar(20),
	"upload_hash" varchar(64),
	"jpeg" "bytea",
	CONSTRAINT "training_photo_chronology" CHECK ("training_photos"."expires_at" > "training_photos"."requested_at"
    and (("training_photos"."status" in ('ready', 'saved')) = ("training_photos"."captured_at" is not null))),
	CONSTRAINT "training_photo_status" CHECK ("training_photos"."status" in ('pending', 'ready', 'saved', 'failed', 'discarded')),
	CONSTRAINT "training_photo_bytes" CHECK (("training_photos"."status" in ('ready', 'saved')) = ("training_photos"."jpeg" is not null)
    and ("training_photos"."jpeg" is null or octet_length("training_photos"."jpeg") between 1 and 1048576))
);
--> statement-breakpoint
CREATE TABLE "training_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cabinet_id" uuid NOT NULL,
	"label" varchar(64) NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "training_session_scope" UNIQUE("id","cabinet_id"),
	CONSTRAINT "training_session_label" CHECK ("training_sessions"."label" ~ '^[a-z0-9][a-z0-9_-]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "training_photos" ADD CONSTRAINT "training_photos_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_photos" ADD CONSTRAINT "training_photo_scope" FOREIGN KEY ("session_id","cabinet_id") REFERENCES "public"."training_sessions"("id","cabinet_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_sessions" ADD CONSTRAINT "training_sessions_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_sessions" ADD CONSTRAINT "training_sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "training_photo_session" ON "training_photos" USING btree ("session_id","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "training_photo_active" ON "training_photos" USING btree ("cabinet_id") WHERE "training_photos"."status" in ('pending', 'ready');--> statement-breakpoint
CREATE INDEX "training_session_cabinet" ON "training_sessions" USING btree ("cabinet_id","created_at");--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON training_sessions TO skab_app;
--> statement-breakpoint
GRANT UPDATE (completed_at) ON training_sessions TO skab_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON training_photos TO skab_app;
--> statement-breakpoint
GRANT UPDATE (status, expires_at, captured_at, failure, upload_hash, jpeg) ON training_photos TO skab_app;
