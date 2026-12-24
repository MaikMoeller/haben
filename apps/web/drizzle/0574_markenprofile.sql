-- Markenprofile (#245): Kontaktangaben, Zahlungskonto, Logo und Briefpapier je Profil; Verweis aufs Profil an Entwurf,
-- Kontakt und Serienrechnung. Festgeschriebene Rechnungen und Angebote behalten NULL (CHECK) und ihre Siegelformate.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "letterhead_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "letterhead_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "brand" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "email" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "phone" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "website" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "bankverbindung_id" uuid;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "logo" "bytea";--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "logo_format" text;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "logo_sha256" text;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "background" "bytea";--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "background_format" text;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD COLUMN "background_sha256" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "letterhead_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "letterhead_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_letterhead_profile_id_letterhead_profiles_id_fk" FOREIGN KEY ("letterhead_profile_id") REFERENCES "public"."letterhead_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_letterhead_profile_id_letterhead_profiles_id_fk" FOREIGN KEY ("letterhead_profile_id") REFERENCES "public"."letterhead_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD CONSTRAINT "letterhead_profiles_bankverbindung_id_bankverbindungen_id_fk" FOREIGN KEY ("bankverbindung_id") REFERENCES "public"."bankverbindungen"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_letterhead_profile_id_letterhead_profiles_id_fk" FOREIGN KEY ("letterhead_profile_id") REFERENCES "public"."letterhead_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_invoices_letterhead_profile_id_letterhead_profiles_id_fk" FOREIGN KEY ("letterhead_profile_id") REFERENCES "public"."letterhead_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "letterhead_profiles_name" ON "letterhead_profiles" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_markenprofil_entwurf" CHECK ("invoices"."status" = 'draft' or "invoices"."letterhead_profile_id" is null);--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD CONSTRAINT "letterhead_profiles_logo" CHECK (("letterhead_profiles"."logo" is null) = ("letterhead_profiles"."logo_format" is null) and ("letterhead_profiles"."logo" is null) = ("letterhead_profiles"."logo_sha256" is null));--> statement-breakpoint
ALTER TABLE "letterhead_profiles" ADD CONSTRAINT "letterhead_profiles_background" CHECK (("letterhead_profiles"."background" is null) = ("letterhead_profiles"."background_format" is null) and ("letterhead_profiles"."background" is null) = ("letterhead_profiles"."background_sha256" is null));--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_markenprofil_entwurf" CHECK ("quotes"."status" = 'draft' or "quotes"."letterhead_profile_id" is null);
--> statement-breakpoint
-- Neue Spalte an invoices und quotes: Format 7 bzw. 4 liest sie, mit denselben Teilen wie Format 6 bzw. 3 (0571)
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
  EXECUTE haben_seal_builder_sql('haben_doc_invoices_7', spec);
  PERFORM haben_seal_format('invoices', 'haben_doc_invoices_7', haben_seal_paths('invoices', spec));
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
  EXECUTE haben_seal_builder_sql('haben_doc_quotes_4', spec);
  PERFORM haben_seal_format('quotes', 'haben_doc_quotes_4', haben_seal_paths('quotes', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
