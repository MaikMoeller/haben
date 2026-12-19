ALTER TABLE "file_texts" DROP CONSTRAINT "file_texts_eine_quelle";--> statement-breakpoint
ALTER TABLE "file_texts" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "file_texts" ADD CONSTRAINT "file_texts_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_texts" ADD CONSTRAINT "file_texts_invoice_id_unique" UNIQUE("invoice_id");--> statement-breakpoint
ALTER TABLE "file_texts" ADD CONSTRAINT "file_texts_eine_quelle" CHECK (num_nonnulls("file_texts"."document_id", "file_texts"."invoice_id", "file_texts"."lexoffice_voucher_file_id", "file_texts"."legacy_order_file_id") = 1);