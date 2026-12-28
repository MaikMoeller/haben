CREATE TABLE "datev_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"last_entry_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "datev_exports_period" CHECK ("datev_exports"."period_from" <= "datev_exports"."period_to")
);
--> statement-breakpoint
ALTER TABLE "datev_exports" ADD CONSTRAINT "datev_exports_last_entry_id_journal_entries_id_fk" FOREIGN KEY ("last_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;