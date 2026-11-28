CREATE TYPE "public"."observation_topic" AS ENUM('kamera/resultat', 'laage/status', 'laas/status', 'arduino/forbindelse', 'pi/forbindelse');--> statement-breakpoint
CREATE TABLE "cabinet_observations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cabinet_id" uuid NOT NULL,
	"topic" "observation_topic" NOT NULL,
	"data" jsonb NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cabinets" ADD COLUMN "slug" varchar(32);--> statement-breakpoint
ALTER TABLE "cabinets" ADD COLUMN "ingest_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "cabinet_observations" ADD CONSTRAINT "cabinet_observations_cabinet_id_cabinets_id_fk" FOREIGN KEY ("cabinet_id") REFERENCES "public"."cabinets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cabinet_observations_cabinet_time_idx" ON "cabinet_observations" USING btree ("cabinet_id","observed_at");--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_slug_unique" UNIQUE("slug");--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_ingest_token_hash_unique" UNIQUE("ingest_token_hash");--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_slug_format" CHECK ("cabinets"."slug" is null or "cabinets"."slug" ~ '^[a-z0-9_]{1,32}$');--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_token_hash_format" CHECK ("cabinets"."ingest_token_hash" is null or "cabinets"."ingest_token_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_token_requires_slug" CHECK ("cabinets"."ingest_token_hash" is null or "cabinets"."slug" is not null);--> statement-breakpoint
GRANT SELECT, INSERT ON cabinet_observations TO skab_app;
--> statement-breakpoint
GRANT UPDATE (last_observed_at) ON cabinets TO skab_app;
