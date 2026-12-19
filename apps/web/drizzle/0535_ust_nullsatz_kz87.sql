-- Das neue Format landet im Audit-Log; der Akteur muss system:migration sein, sonst gilt die Instanz als Bestand mit Daten
-- (app-version.ts). Eine frühere Migration kann ihn zurückgesetzt haben.
SELECT set_config('haben.actor', 'system:migration', true);--> statement-breakpoint
SELECT haben_migration_begin();--> statement-breakpoint
ALTER TABLE "vat_returns" ADD COLUMN "kz87" bigint;--> statement-breakpoint
-- Neue Spalte an vat_returns (#3407, Umsätze zu 0 % nach § 12 Abs. 3 UStG): Format 3 der Art vat_returns liest sie, mit
-- denselben Teilen wie Format 2 (0495). Gesendete Anmeldungen behalten NULL; ihre Siegel bleiben in Format 1 bzw. 2
-- (docs/entwicklung.md, Versiegelte Tabellen ändern).
DO $$
DECLARE
  spec jsonb := jsonb_build_object('art', 'vat_returns', 'tabelle', 'vat_returns', 'teile', jsonb_build_array(
    jsonb_build_object('tabelle', 'vat_return_filings', 'fk', 'vat_return_id', 'reihenfolge', jsonb_build_array('id'))));
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_vat_returns_3', spec);
  PERFORM haben_seal_format('vat_returns', 'haben_doc_vat_returns_3', haben_seal_paths('vat_returns', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
