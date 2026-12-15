ALTER TABLE "delivery_note_drafts" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "delivery_notes" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" ADD CONSTRAINT "delivery_note_drafts_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_note_drafts_invoice" ON "delivery_note_drafts" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "delivery_notes_invoice" ON "delivery_notes" USING btree ("invoice_id");--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" ADD CONSTRAINT "delivery_note_drafts_ein_bezug" CHECK ("delivery_note_drafts"."order_confirmation_id" is null or "delivery_note_drafts"."invoice_id" is null);--> statement-breakpoint
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_ein_bezug" CHECK ("delivery_notes"."order_confirmation_id" is null or "delivery_notes"."invoice_id" is null);