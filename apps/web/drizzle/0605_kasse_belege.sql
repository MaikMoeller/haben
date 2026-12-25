CREATE TABLE "cash_entry_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cash_entry_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cash_entry_files" ADD CONSTRAINT "cash_entry_files_cash_entry_id_cash_entries_id_fk" FOREIGN KEY ("cash_entry_id") REFERENCES "public"."cash_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_entry_files_unique" ON "cash_entry_files" USING btree ("cash_entry_id","sha256");--> statement-breakpoint
CREATE INDEX "cash_entry_files_sha256" ON "cash_entry_files" USING btree ("sha256");