-- Arbeitsanteil einer Position und eines Artikels (#3620, § 35a EStG): Prozent oder Betrag je Einheit, nur mit dem Kennzeichen
-- arbeitskosten (0314). Ohne Standardwert: Festgeschriebene Rechnungs- und Angebotspositionen behalten NULL, die ganze Position
-- zählt weiter, und ihre Siegel bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "arbeitsanteil_prozent" integer;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "arbeitsanteil_betrag" bigint;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "arbeitsanteil_prozent" integer;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "arbeitsanteil_betrag" bigint;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "arbeitsanteil_prozent" integer;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "arbeitsanteil_betrag" bigint;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_arbeitsanteil" CHECK (num_nonnulls("articles"."arbeitsanteil_prozent", "articles"."arbeitsanteil_betrag") <= "articles"."arbeitskosten"::int);--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_arbeitsanteil_prozent" CHECK ("articles"."arbeitsanteil_prozent" between 1 and 10000);--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_arbeitsanteil_betrag" CHECK ("articles"."arbeitsanteil_betrag" > 0);--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_arbeitsanteil" CHECK (num_nonnulls("invoice_lines"."arbeitsanteil_prozent", "invoice_lines"."arbeitsanteil_betrag") <= "invoice_lines"."arbeitskosten"::int);--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_arbeitsanteil_prozent" CHECK ("invoice_lines"."arbeitsanteil_prozent" between 1 and 10000);--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_arbeitsanteil_betrag" CHECK ("invoice_lines"."arbeitsanteil_betrag" > 0);--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_arbeitsanteil" CHECK (num_nonnulls("quote_lines"."arbeitsanteil_prozent", "quote_lines"."arbeitsanteil_betrag") <= "quote_lines"."arbeitskosten"::int);--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_arbeitsanteil_prozent" CHECK ("quote_lines"."arbeitsanteil_prozent" between 1 and 10000);--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_arbeitsanteil_betrag" CHECK ("quote_lines"."arbeitsanteil_betrag" > 0);
--> statement-breakpoint
-- Format 11 der Rechnungen und Format 5 der Angebote lesen die neuen Spalten, mit denselben Teilen wie Format 10 (0610) und 4 (0574)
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_11', rechnungen);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_11', haben_seal_paths('invoices', rechnungen));
  EXECUTE haben_seal_builder_sql('haben_doc_quotes_5', angebote);
  PERFORM haben_seal_format('quotes', 'haben_doc_quotes_5', haben_seal_paths('quotes', angebote));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
