-- Kaution als Position einer Rechnung (#1664). Ohne Standardwert und nie false: Festgeschriebene Positionen behalten NULL, und ihre
-- Siegel bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "kaution" boolean;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_kaution" CHECK ("invoice_lines"."kaution" is null or ("invoice_lines"."kaution" and "invoice_lines"."tax_rate" = 0 and num_nonnulls("invoice_lines"."discount_percent", "invoice_lines"."discount_amount", "invoice_lines"."deduction_of", "invoice_lines"."own_account_id") = 0 and not "invoice_lines"."arbeitskosten"));
--> statement-breakpoint
-- Format 13 der Rechnungen liest die neue Spalte, mit denselben Teilen wie Format 12 (0674)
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
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_13', rechnungen);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_13', haben_seal_paths('invoices', rechnungen));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);