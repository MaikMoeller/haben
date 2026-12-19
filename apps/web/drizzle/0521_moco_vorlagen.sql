CREATE TABLE "moco_recurring_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"moco_id" text NOT NULL,
	"import_id" uuid NOT NULL,
	"recurring_id" uuid,
	"hints" jsonb NOT NULL,
	"raw" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moco_recurring_templates_moco_id_unique" UNIQUE("moco_id")
);
--> statement-breakpoint
ALTER TABLE "moco_recurring_templates" ADD CONSTRAINT "moco_recurring_templates_import_id_lexoffice_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."lexoffice_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moco_recurring_templates" ADD CONSTRAINT "moco_recurring_templates_recurring_id_recurring_invoices_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring_invoices"("id") ON DELETE set null ON UPDATE no action;