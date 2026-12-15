SELECT haben_migration_begin();--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "confirmation_position" smallint;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "order_confirmation_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_order_confirmation_id_order_confirmations_id_fk" FOREIGN KEY ("order_confirmation_id") REFERENCES "public"."order_confirmations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoices_order_confirmation" ON "invoices" USING btree ("order_confirmation_id");--> statement-breakpoint
-- Neue Spalten an invoices und invoice_lines (#2828): Format 2 der Art invoices liest sie, mit denselben Teilen wie Format 1
-- (0480). Festgeschriebene Rechnungen behalten NULL; ihre Siegel bleiben in Format 1 (docs/entwicklung.md, Versiegelte Tabellen ändern).
DO $$
DECLARE
  spec jsonb := jsonb_build_object('art', 'invoices', 'tabelle', 'invoices', 'teile', jsonb_build_array(
    jsonb_build_object('tabelle', 'invoice_lines', 'fk', 'invoice_id', 'reihenfolge', jsonb_build_array('id')),
    jsonb_build_object('tabelle', 'invoice_taxes', 'fk', 'invoice_id', 'reihenfolge', jsonb_build_array('rate')),
    jsonb_build_object('tabelle', 'invoice_attachments', 'fk', 'invoice_id', 'reihenfolge', jsonb_build_array('id'))));
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_2', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_2', haben_seal_paths('invoices', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
