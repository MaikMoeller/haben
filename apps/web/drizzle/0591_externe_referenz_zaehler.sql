-- Zähler neben der externen Referenz (#1315): Nach dem Storno trägt eine neue Rechnung dieselbe Referenz mit dem nächsten
-- Zähler. Vorhandene Rechnungen haben 0 aus dem Standardwert, ohne dass ihre Zeilen neu geschrieben werden; ihre Siegel
-- behalten Format und Inhalt. Der eindeutige Index wechselt in derselben Transaktion:
-- Solange jeder Zähler 0 ist, lehnt er dieselben Paare ab wie vorher. Zeilen ohne Referenz (NULL) erfasst er wie bisher nicht.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
DROP INDEX "invoices_external_ref";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "external_sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_external_ref" ON "invoices" USING btree ("external_source","external_id","external_sequence");
--> statement-breakpoint
-- Neue Spalte an invoices: Format 8 liest sie, mit denselben Teilen wie Format 7 (0574)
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_8', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_8', haben_seal_paths('invoices', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
