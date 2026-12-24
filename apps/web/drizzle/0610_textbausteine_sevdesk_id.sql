ALTER TABLE "text_blocks" ADD COLUMN "sevdesk_id" text;--> statement-breakpoint
ALTER TABLE "text_blocks" ADD CONSTRAINT "text_blocks_sevdesk_id_unique" UNIQUE("sevdesk_id");