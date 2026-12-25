CREATE TABLE "recurring_invoice_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recurring_id" uuid NOT NULL,
	"next_only" boolean NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recurring_invoice_attachments" ADD CONSTRAINT "recurring_invoice_attachments_recurring_id_recurring_invoices_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring_invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_invoice_attachments_file" ON "recurring_invoice_attachments" USING btree ("recurring_id","sha256");--> statement-breakpoint
CREATE INDEX "recurring_invoice_attachments_sha256" ON "recurring_invoice_attachments" USING btree ("sha256");