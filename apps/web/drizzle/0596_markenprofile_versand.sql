DROP INDEX "text_blocks_standard";--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "mail_from_address" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "mail_from_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "mail_reply_to" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "mail_templates" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "belegtexte" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "text_blocks" ADD COLUMN "letterhead_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "text_blocks" ADD CONSTRAINT "text_blocks_letterhead_profile_id_letterhead_profiles_id_fk" FOREIGN KEY ("letterhead_profile_id") REFERENCES "public"."letterhead_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "text_blocks_standard_markenprofil" ON "text_blocks" USING btree ("letterhead_profile_id","standard_fuer","kind") WHERE "text_blocks"."letterhead_profile_id" is not null and "text_blocks"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "text_blocks_standard" ON "text_blocks" USING btree ("standard_fuer","kind") WHERE "text_blocks"."standard_fuer" is not null and "text_blocks"."archived_at" is null and "text_blocks"."letterhead_profile_id" is null;--> statement-breakpoint
ALTER TABLE "text_blocks" ADD CONSTRAINT "text_blocks_markenprofil" CHECK ("text_blocks"."letterhead_profile_id" is null or "text_blocks"."standard_fuer" is not null);