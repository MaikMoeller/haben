-- Mehrere Anlagegüter je Beleg (#1469): documents.further_assets, document_splits.asset_number und assets.document_asset_number;
-- ohne set_config stünden die neuen seal_formats-Zeilen ohne Akteur im Audit-Log.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();--> statement-breakpoint
ALTER TABLE "assets" DROP CONSTRAINT "assets_document_id_unique";--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "document_asset_number" smallint;--> statement-breakpoint
ALTER TABLE "document_splits" ADD COLUMN "asset_number" smallint;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "further_assets" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "assets_document_asset_number_key" ON "assets" USING btree ("document_id",coalesce("document_asset_number", 1));--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_document_asset_number" CHECK ("assets"."document_asset_number" is null or ("assets"."document_id" is not null and "assets"."document_asset_number" >= 1));--> statement-breakpoint
ALTER TABLE "document_splits" ADD CONSTRAINT "document_splits_asset_number" CHECK ("document_splits"."asset_number" is null or ("document_splits"."asset_number" >= 1 and "document_splits"."category" is not distinct from 'anlage'));--> statement-breakpoint
-- Neue Spalten an documents und document_splits: Format 7 liest sie, mit denselben Teilen wie Format 6 (0556). An der Anlage
-- liest Format 2 dieselben Spalten wie Format 1 (0480) und die Nummer. Festgeschriebene Zeilen behalten NULL; ihre Siegel
-- bleiben im bisherigen Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
DO $$
DECLARE
  belege jsonb := jsonb_build_object('art', 'documents', 'tabelle', 'documents', 'teile', jsonb_build_array(
    jsonb_build_object('tabelle', 'document_amounts', 'fk', 'document_id', 'reihenfolge', jsonb_build_array('id')),
    jsonb_build_object('tabelle', 'document_splits', 'fk', 'document_id', 'reihenfolge', jsonb_build_array('position'))));
  anlagen jsonb := jsonb_build_object('art', 'assets', 'tabelle', 'assets', 'spalten', jsonb_build_array('id', 'kind', 'method',
    'account', 'acquisition_date', 'cost', 'useful_life_months', 'document_id', 'document_asset_number', 'opening_date',
    'opening_book_value', 'opening_entry_id', 'private_use', 'degressive_rate', 'memo_value', 'kost1_id', 'kost2_id'));
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_documents_7', belege);
  PERFORM haben_seal_format('documents', 'haben_doc_documents_7', haben_seal_paths('documents', belege));
  EXECUTE haben_seal_builder_sql('haben_doc_assets_2', anlagen);
  PERFORM haben_seal_format('assets', 'haben_doc_assets_2', haben_seal_paths('assets', anlagen));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
