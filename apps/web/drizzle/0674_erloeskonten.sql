-- Eigenes Erlöskonto einer Rechnungsposition (#1281). Ohne Standardwert: Festgeschriebene Positionen behalten NULL, buchen wie
-- bisher auf das Standardkonto, und ihre Siegel bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "own_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_own_account_id_own_accounts_id_fk" FOREIGN KEY ("own_account_id") REFERENCES "public"."own_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Format 12 der Rechnungen liest die neue Spalte, mit denselben Teilen wie Format 11 (0617)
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_12', rechnungen);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_12', haben_seal_paths('invoices', rechnungen));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);