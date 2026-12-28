CREATE TABLE "sepa_payslip_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"payslip_id" uuid NOT NULL,
	"end_to_end_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"creditor_name" text NOT NULL,
	"creditor_iban" text NOT NULL,
	"remittance" text NOT NULL,
	CONSTRAINT "sepa_payslip_items_end_to_end_id_unique" UNIQUE("end_to_end_id"),
	CONSTRAINT "sepa_payslip_items_amount" CHECK ("sepa_payslip_items"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "sepa_payslip_items" ADD CONSTRAINT "sepa_payslip_items_transfer_id_sepa_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."sepa_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sepa_payslip_items" ADD CONSTRAINT "sepa_payslip_items_payslip_id_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "public"."payslips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sepa_payslip_items_payslip" ON "sepa_payslip_items" USING btree ("payslip_id");