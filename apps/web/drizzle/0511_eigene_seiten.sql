CREATE TYPE "public"."custom_page_open_mode" AS ENUM('frame', 'new_tab', 'same_tab');--> statement-breakpoint
CREATE TYPE "public"."custom_page_position" AS ENUM('before', 'after');--> statement-breakpoint
ALTER TABLE "custom_pages" RENAME COLUMN "open_in_new_tab" TO "open_mode";--> statement-breakpoint
ALTER TABLE "custom_pages" ADD COLUMN "position" "custom_page_position" DEFAULT 'after' NOT NULL;--> statement-breakpoint
-- #3242: Die bisherige Wahl ohne UPDATE und damit ohne künstliche Einträge im Änderungsprotokoll übernehmen.
ALTER TABLE "custom_pages" ALTER COLUMN "open_mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "custom_pages" ALTER COLUMN "open_mode" TYPE "custom_page_open_mode"
  USING (CASE WHEN "open_mode" THEN 'new_tab' ELSE 'frame' END)::"custom_page_open_mode";--> statement-breakpoint
ALTER TABLE "custom_pages" ALTER COLUMN "open_mode" SET DEFAULT 'frame';
