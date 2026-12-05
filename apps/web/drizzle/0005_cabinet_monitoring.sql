ALTER TYPE "public"."event_type" ADD VALUE 'cabinet_thresholds_updated';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'cabinet_climate_changed';--> statement-breakpoint
ALTER TYPE "public"."observation_topic" ADD VALUE 'pi/heartbeat';--> statement-breakpoint
ALTER TABLE "cabinets" ADD COLUMN "esp32_locker_id" varchar(32) DEFAULT '01' NOT NULL;--> statement-breakpoint
ALTER TABLE "cabinets" ADD COLUMN "climate_limits" jsonb;--> statement-breakpoint
ALTER TABLE "cabinets" ADD COLUMN "climate_alert" jsonb;--> statement-breakpoint
CREATE INDEX "cabinet_observations_latest_idx" ON "cabinet_observations" USING btree ("cabinet_id","topic","observed_at" DESC NULLS LAST,"received_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cabinet_observations_retention_idx" ON "cabinet_observations" USING btree ("topic","observed_at");--> statement-breakpoint
ALTER TABLE "cabinets" ADD CONSTRAINT "cabinets_esp32_locker_id_format" CHECK ("cabinets"."esp32_locker_id" ~ '^[a-z0-9_]{1,32}$');
--> statement-breakpoint
GRANT UPDATE (climate_limits, climate_alert) ON cabinets TO skab_app;
