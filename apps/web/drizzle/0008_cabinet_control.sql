ALTER TYPE "public"."event_type" ADD VALUE 'cabinet_access';--> statement-breakpoint
CREATE TABLE "cabinet_access" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"cabinet_id" uuid NOT NULL,
	"boot_id" varchar(32) NOT NULL,
	"request_id" varchar(32) NOT NULL,
	"equipment_id" uuid,
	"user_id" uuid,
	"digest" varchar(64) NOT NULL,
	"action" varchar(8),
	"camera_label" varchar(64),
	"status" varchar(12) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cabinet_access_status" CHECK ("cabinet_access"."status" in ('denied', 'open', 'finished', 'abandoned')),
	CONSTRAINT "cabinet_access_action" CHECK ("cabinet_access"."action" in ('loan', 'return'))
);
--> statement-breakpoint
CREATE TABLE "cabinet_captures" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"session_id" varchar(32) NOT NULL,
	"outcome" varchar(12) NOT NULL,
	"frame" varchar(36) NOT NULL,
	CONSTRAINT "cabinet_capture_outcome" CHECK ("cabinet_captures"."outcome" in ('accepted', 'wrong_item', 'uncertain', 'error'))
);
--> statement-breakpoint
CREATE TABLE "cabinet_control" (
	"cabinet_id" uuid PRIMARY KEY NOT NULL,
	"equipment_id" uuid,
	"camera_label" varchar(64),
	"state" jsonb,
	"seen_at" timestamp with time zone,
	"recovery" jsonb,
	"recovery_until" timestamp with time zone,
	CONSTRAINT "cabinet_control_equipment_id_unique" UNIQUE("equipment_id"),
	CONSTRAINT "cabinet_control_assignment" CHECK (("cabinet_control"."equipment_id" is null) = ("cabinet_control"."camera_label" is null))
);
--> statement-breakpoint
CREATE TABLE "cabinet_journal" (
	"cabinet_id" uuid NOT NULL,
	"event_id" varchar(32) NOT NULL,
	"kind" varchar(32) NOT NULL,
	"session_id" varchar(32) NOT NULL,
	"data" jsonb NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cabinet_access" ADD CONSTRAINT "cabinet_access_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_access" ADD CONSTRAINT "cabinet_access_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_access" ADD CONSTRAINT "cabinet_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_captures" ADD CONSTRAINT "cabinet_captures_session_id_cabinet_access_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cabinet_access"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_control" ADD CONSTRAINT "cabinet_control_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_control" ADD CONSTRAINT "cabinet_control_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_journal" ADD CONSTRAINT "cabinet_journal_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cabinet_access_request" ON "cabinet_access" USING btree ("cabinet_id","boot_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cabinet_access_open" ON "cabinet_access" USING btree ("cabinet_id") WHERE "cabinet_access"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "cabinet_journal_event" ON "cabinet_journal" USING btree ("cabinet_id","event_id");--> statement-breakpoint
CREATE INDEX "cabinet_journal_session" ON "cabinet_journal" USING btree ("cabinet_id","session_id");--> statement-breakpoint
CREATE INDEX "cabinet_journal_review" ON "cabinet_journal" USING btree ("cabinet_id") WHERE "cabinet_journal"."needs_review";--> statement-breakpoint
GRANT SELECT ON cabinet_control, cabinet_access, cabinet_journal, cabinet_captures TO skab_app;
--> statement-breakpoint
GRANT INSERT (cabinet_id), UPDATE (state, seen_at, recovery, recovery_until) ON cabinet_control TO skab_app;
--> statement-breakpoint
GRANT INSERT ON cabinet_access, cabinet_journal, cabinet_captures TO skab_app;
--> statement-breakpoint
GRANT UPDATE (status) ON cabinet_access TO skab_app;
--> statement-breakpoint
GRANT UPDATE (needs_review, confirmed) ON cabinet_journal TO skab_app;
--> statement-breakpoint
GRANT INSERT (equipment_id, user_id, due_at), UPDATE (returned_at, status) ON loans TO skab_app;
