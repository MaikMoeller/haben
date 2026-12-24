-- Textzeile nach einer Position (#1210). Ohne Standardwert: Festgeschriebene Rechnungs- und Angebotspositionen behalten
-- NULL, ihre Siegel bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "text_after" text;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "text_after" text;--> statement-breakpoint
-- Format 6 der Rechnungen und Format 3 der Angebote lesen die neue Spalte, mit denselben Teilen wie Format 5 (0542) und 2 (0543)
DO $$
DECLARE
  rechnungen jsonb := '{
    "tabelle": "invoices",
    "teile": [
      {"tabelle": "invoice_lines", "fk": "invoice_id", "reihenfolge": ["id"]},
      {"tabelle": "invoice_taxes", "fk": "invoice_id", "reihenfolge": ["rate"]},
      {"tabelle": "invoice_attachments", "fk": "invoice_id", "reihenfolge": ["id"]}
    ]
  }';
  angebote jsonb := '{
    "tabelle": "quotes",
    "ohne": ["decision", "decided_at", "invoice_id", "updated_at"],
    "teile": [
      {"tabelle": "quote_lines", "fk": "quote_id", "reihenfolge": ["id"]},
      {"tabelle": "quote_attachments", "fk": "quote_id", "reihenfolge": ["id"]}
    ]
  }';
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_6', rechnungen);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_6', haben_seal_paths('invoices', rechnungen));
  EXECUTE haben_seal_builder_sql('haben_doc_quotes_3', angebote);
  PERFORM haben_seal_format('quotes', 'haben_doc_quotes_3', haben_seal_paths('quotes', angebote));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
