ALTER TABLE "elster_jobs" ADD COLUMN "lock_key" text;--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD COLUMN "handed_over_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD COLUMN "ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD COLUMN "clarification" text;--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD COLUMN "clarification_note" text;--> statement-breakpoint
ALTER TABLE "elster_jobs" ADD CONSTRAINT "elster_jobs_clarification" CHECK ("elster_jobs"."clarification" is null or ("elster_jobs"."acknowledged_at" is not null and "elster_jobs"."clarification_note" is not null));