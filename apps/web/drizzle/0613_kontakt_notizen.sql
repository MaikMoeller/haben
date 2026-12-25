CREATE TABLE "contact_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"text" text NOT NULL,
	"source" text,
	"external_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone,
	CONSTRAINT "contact_notes_text" CHECK (length(btrim("contact_notes"."text")) > 0),
	CONSTRAINT "contact_notes_origin" CHECK (("contact_notes"."source" is null) = ("contact_notes"."external_id" is null)),
	CONSTRAINT "contact_notes_updated" CHECK (("contact_notes"."updated_by" is null) = ("contact_notes"."updated_at" is null))
);
--> statement-breakpoint
ALTER TABLE "contact_notes" ADD CONSTRAINT "contact_notes_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_notes_contact" ON "contact_notes" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_notes_source_external" ON "contact_notes" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "contact_notes_text_trgm_idx" ON "contact_notes" USING gin (haben_unaccent("text") gin_trgm_ops);