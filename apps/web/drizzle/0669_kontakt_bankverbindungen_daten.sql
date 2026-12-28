-- Die IBAN jedes Kontakts wird seine bevorzugte Bankverbindung (#915), unverändert auch in contacts.iban. Kontakte ohne IBAN
-- bleiben unberührt, also ohne neue Version.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
UPDATE "contacts" SET "bankverbindungen" = jsonb_build_array(jsonb_build_object(
  'iban', "iban", 'bic', '', 'kontoinhaber', '', 'bezeichnung', '', 'bevorzugt', true, 'aktiv', true
))
WHERE btrim("iban") <> '';