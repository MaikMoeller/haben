-- Lieferschein, den eine Rechnungsposition abrechnet (#3546). Festgeschriebene Rechnungen behalten NULL; ihre Siegel
-- bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "delivery_note_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_delivery_note_id_delivery_notes_id_fk" FOREIGN KEY ("delivery_note_id") REFERENCES "public"."delivery_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_lines_delivery_note" ON "invoice_lines" USING btree ("delivery_note_id");--> statement-breakpoint
-- Neue Spalte an invoice_lines: Format 10 liest sie, mit denselben Teilen wie Format 9 (0603)
DO $$
DECLARE
  spec jsonb := '{
    "tabelle": "invoices",
    "teile": [
      {"tabelle": "invoice_lines", "fk": "invoice_id", "reihenfolge": ["id"]},
      {"tabelle": "invoice_taxes", "fk": "invoice_id", "reihenfolge": ["rate"]},
      {"tabelle": "invoice_attachments", "fk": "invoice_id", "reihenfolge": ["id"]}
    ]
  }';
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_10', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_10', haben_seal_paths('invoices', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
