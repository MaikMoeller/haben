CREATE TABLE "invoice_post_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_post_attachments" ADD CONSTRAINT "invoice_post_attachments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_post_attachments_file" ON "invoice_post_attachments" USING btree ("invoice_id","sha256");--> statement-breakpoint
CREATE INDEX "invoice_post_attachments_sha256" ON "invoice_post_attachments" USING btree ("sha256");