-- Referenzen nach EN 16931 (#688): BT-11, BT-12, BT-15 und BT-17 bis BT-19 an Rechnung und Angebot, alle an der Vorlage
-- wiederkehrender Rechnungen, Bestellung und Vertrag als Vorgabe am Kontakt. Festgeschriebene Rechnungen und Angebote
-- behalten NULL; ihre Siegel bleiben in ihrem Format (docs/entwicklung.md, Versiegelte Tabellen ändern).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "buyer_order_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "contract_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "project_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "contract_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "receiving_advice_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tender_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "invoiced_object_identifier" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "invoiced_object_scheme" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "buyer_accounting_reference" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "project_reference" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "contract_reference" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "receiving_advice_reference" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "tender_reference" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "invoiced_object_identifier" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "invoiced_object_scheme" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "buyer_accounting_reference" text;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "buyer_order_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "seller_order_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "despatch_advice_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "project_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "contract_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "receiving_advice_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "tender_reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "invoiced_object_identifier" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "invoiced_object_scheme" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "buyer_accounting_reference" text DEFAULT '' NOT NULL;
--> statement-breakpoint
-- Neue Spalten an invoices und quotes: Format 14 bzw. 7 liest sie, mit denselben Teilen wie Format 13 (0675) bzw. 6 (0662)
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_14', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_14', haben_seal_paths('invoices', spec));
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  spec jsonb := jsonb_build_object('art', 'quotes', 'tabelle', 'quotes',
    'ohne', jsonb_build_array('decision', 'decided_at', 'invoice_id', 'updated_at'),
    'teile', jsonb_build_array(
      jsonb_build_object('tabelle', 'quote_lines', 'fk', 'quote_id', 'reihenfolge', jsonb_build_array('id')),
      jsonb_build_object('tabelle', 'quote_attachments', 'fk', 'quote_id', 'reihenfolge', jsonb_build_array('id'))));
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_quotes_7', spec);
  PERFORM haben_seal_format('quotes', 'haben_doc_quotes_7', haben_seal_paths('quotes', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);