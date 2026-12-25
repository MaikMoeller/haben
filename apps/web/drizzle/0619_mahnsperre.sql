CREATE TABLE "dunning_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"hold_until" date NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "dunning_holds_invoice_id_unique" UNIQUE("invoice_id"),
	CONSTRAINT "dunning_holds_reason" CHECK (length(btrim("dunning_holds"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "dunning_holds" ADD CONSTRAINT "dunning_holds_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;