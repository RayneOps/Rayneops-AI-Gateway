ALTER TABLE "models" DROP CONSTRAINT "models_provider_ck";--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "policy" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "actual_model" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "retries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "reserved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "cost_micros" integer;--> statement-breakpoint
ALTER TABLE "models" ADD CONSTRAINT "models_provider_ck" CHECK ("models"."provider" in ('openrouter', 'nvidia', 'gemini','mock'));