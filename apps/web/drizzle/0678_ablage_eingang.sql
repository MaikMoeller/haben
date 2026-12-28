ALTER TABLE "archive_deliveries" ALTER COLUMN "invoice_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "archive_target" ADD COLUMN "incoming" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "archive_target" ADD COLUMN "incoming_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD COLUMN "file_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD COLUMN "previous_files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "archive_deliveries_file_url" ON "archive_deliveries" USING btree ("sha256","url") WHERE "archive_deliveries"."invoice_id" is null;