ALTER TABLE "contacts" ADD COLUMN "payment_reminders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dunnings" ADD COLUMN "prepared" boolean DEFAULT false NOT NULL;