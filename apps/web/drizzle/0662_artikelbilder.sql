-- Bild am Artikel und an der Angebotsposition (#3342). Ohne Standardwerte, damit festgeschriebene Angebote bleiben, wie sie
-- sind; neue Siegel nehmen die beiden Spalten in Format 6 auf.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "image_sha256" text;
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "image_sha256" text;
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "hide_image" boolean;
--> statement-breakpoint
DO $$
DECLARE angebote jsonb := '{"tabelle":"quotes","ohne":["decision","decided_at","invoice_id","updated_at"],"teile":[{"tabelle":"quote_lines","fk":"quote_id","reihenfolge":["id"]},{"tabelle":"quote_attachments","fk":"quote_id","reihenfolge":["id"]}]}';
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_quotes_6', angebote);
  PERFORM haben_seal_format('quotes', 'haben_doc_quotes_6', haben_seal_paths('quotes', angebote));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
