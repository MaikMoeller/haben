ALTER TABLE "extraction_key" ALTER COLUMN "ciphertext" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "extraction_key" ADD COLUMN "provider" text DEFAULT 'anthropic' NOT NULL;--> statement-breakpoint
ALTER TABLE "extraction_key" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "extraction_key" ADD COLUMN "endpoint" text;