CREATE TABLE "recurring_invoice_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"recurring_id" uuid NOT NULL,
	"recurring_date" date NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recurring_invoice_merges" ADD CONSTRAINT "recurring_invoice_merges_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_invoice_merges" ADD CONSTRAINT "recurring_invoice_merges_recurring_id_recurring_invoices_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_invoice_merges_date" ON "recurring_invoice_merges" USING btree ("recurring_id","recurring_date");--> statement-breakpoint
CREATE INDEX "recurring_invoice_merges_invoice" ON "recurring_invoice_merges" USING btree ("invoice_id");