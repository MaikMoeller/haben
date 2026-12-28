CREATE TABLE "installment_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"agreed_on" date NOT NULL,
	"installments" jsonb NOT NULL,
	"called_on" date,
	"lifted_on" date,
	"pdf_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_plans_installments" CHECK (jsonb_array_length("installment_plans"."installments") >= 2)
);
--> statement-breakpoint
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "installment_plans_invoice" ON "installment_plans" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_plans_geltend" ON "installment_plans" USING btree ("invoice_id") WHERE "installment_plans"."lifted_on" is null;