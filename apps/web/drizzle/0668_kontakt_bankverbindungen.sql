ALTER TABLE "document_iban_decisions" DROP CONSTRAINT "document_iban_decisions_wahl";--> statement-breakpoint
ALTER TABLE "document_iban_decisions" DROP CONSTRAINT "document_iban_decisions_abweichend";--> statement-breakpoint
ALTER TABLE "document_iban_decisions" ALTER COLUMN "rechnungs_iban" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "bankverbindungen" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_bankverbindungen" CHECK (jsonb_typeof("contacts"."bankverbindungen") = 'array' and ("contacts"."bankverbindungen" = '[]' or (
        jsonb_array_length(jsonb_path_query_array("contacts"."bankverbindungen", '$[*] ? (@.bevorzugt == true)')) <= 1
        and "contacts"."iban" = coalesce(jsonb_path_query_first("contacts"."bankverbindungen", '$[*] ? (@.bevorzugt == true && @.aktiv == true).iban') #>> '{}', ''))));--> statement-breakpoint
ALTER TABLE "document_iban_decisions" ADD CONSTRAINT "document_iban_decisions_rechnung" CHECK ("document_iban_decisions"."wahl" = 'bankverbindung' or "document_iban_decisions"."rechnungs_iban" is not null);--> statement-breakpoint
ALTER TABLE "document_iban_decisions" ADD CONSTRAINT "document_iban_decisions_wahl" CHECK ("document_iban_decisions"."wahl" in ('kontakt', 'e-rechnung', 'bankverbindung'));--> statement-breakpoint
ALTER TABLE "document_iban_decisions" ADD CONSTRAINT "document_iban_decisions_abweichend" CHECK ("document_iban_decisions"."wahl" = 'bankverbindung' or "document_iban_decisions"."kontakt_iban" is null or "document_iban_decisions"."kontakt_iban" <> "document_iban_decisions"."rechnungs_iban");