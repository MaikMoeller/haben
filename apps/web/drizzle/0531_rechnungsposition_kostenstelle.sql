-- Neue interne Zuordnungen für Rechnungen. Festgeschriebene Zeilen und die Formate 0–3 bleiben unverändert.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "kost1_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "kost2_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "default_kost1_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "default_kost2_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_kost1_id_cost_centers_id_fk" FOREIGN KEY ("kost1_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_kost2_id_cost_centers_id_fk" FOREIGN KEY ("kost2_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_default_kost1_id_cost_centers_id_fk" FOREIGN KEY ("default_kost1_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_default_kost2_id_cost_centers_id_fk" FOREIGN KEY ("default_kost2_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Format 4 liest dieselben drei Kindtabellen wie Format 3 sowie die neuen Spalten an Rechnung und Position.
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_4', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_4', haben_seal_paths('invoices', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
