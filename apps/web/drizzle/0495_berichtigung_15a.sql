CREATE TABLE "input_tax_adjustments" (
	"year" smallint PRIMARY KEY NOT NULL,
	"real_estate_deductible" bigint DEFAULT 0 NOT NULL,
	"real_estate_repayable" bigint DEFAULT 0 NOT NULL,
	"other_deductible" bigint DEFAULT 0 NOT NULL,
	"other_repayable" bigint DEFAULT 0 NOT NULL,
	"single_use_deductible" bigint DEFAULT 0 NOT NULL,
	"single_use_repayable" bigint DEFAULT 0 NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"other_reason" text,
	"note" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "input_tax_adjustments_year" CHECK ("input_tax_adjustments"."year" between 2000 and 2100),
	CONSTRAINT "input_tax_adjustments_amounts" CHECK ("input_tax_adjustments"."real_estate_deductible" >= 0 and "input_tax_adjustments"."real_estate_repayable" >= 0 and "input_tax_adjustments"."other_deductible" >= 0 and "input_tax_adjustments"."other_repayable" >= 0 and "input_tax_adjustments"."single_use_deductible" >= 0 and "input_tax_adjustments"."single_use_repayable" >= 0),
	CONSTRAINT "input_tax_adjustments_reasons" CHECK ("input_tax_adjustments"."reasons" <@ array['veraeusserung', 'entnahme', 'besteuerungsform', 'kleinunternehmer', 'vermietung', 'eigennutzung', 'andere']::text[])
);
--> statement-breakpoint
-- Das neue Format landet im Audit-Log; der Akteur muss system:migration sein, sonst gilt die Instanz als Bestand mit Daten
-- (app-version.ts). Eine frühere Migration kann ihn zurückgesetzt haben (0486, 0488, 0491).
SELECT set_config('haben.actor', 'system:migration', true);--> statement-breakpoint
SELECT haben_migration_begin();--> statement-breakpoint
ALTER TABLE "vat_returns" ADD COLUMN "kz64" bigint;--> statement-breakpoint
-- Neue Spalte an vat_returns (#3144): Format 2 der Art vat_returns liest sie, mit denselben Teilen wie Format 1 (0480).
-- Gesendete Anmeldungen behalten NULL; ihre Siegel bleiben in Format 1 (docs/entwicklung.md, Versiegelte Tabellen ändern).
DO $$
DECLARE
  spec jsonb := jsonb_build_object('art', 'vat_returns', 'tabelle', 'vat_returns', 'teile', jsonb_build_array(
    jsonb_build_object('tabelle', 'vat_return_filings', 'fk', 'vat_return_id', 'reihenfolge', jsonb_build_array('id'))));
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_vat_returns_2', spec);
  PERFORM haben_seal_format('vat_returns', 'haben_doc_vat_returns_2', haben_seal_paths('vat_returns', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();--> statement-breakpoint
SELECT set_config('haben.actor', '', true);