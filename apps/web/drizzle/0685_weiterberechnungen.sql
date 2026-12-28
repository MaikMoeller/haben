CREATE TABLE "document_recharges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit" text NOT NULL,
	"cost_cents" bigint NOT NULL,
	"unit_price_cents" bigint NOT NULL,
	"invoice_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_recharges_quantity" CHECK ("document_recharges"."quantity" > 0),
	CONSTRAINT "document_recharges_cost" CHECK ("document_recharges"."cost_cents" > 0),
	CONSTRAINT "document_recharges_unit_price" CHECK ("document_recharges"."unit_price_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "document_recharges" ADD CONSTRAINT "document_recharges_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_recharges" ADD CONSTRAINT "document_recharges_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_recharges" ADD CONSTRAINT "document_recharges_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_recharges_document" ON "document_recharges" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "document_recharges_contact" ON "document_recharges" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "document_recharges_invoice" ON "document_recharges" USING btree ("invoice_id");