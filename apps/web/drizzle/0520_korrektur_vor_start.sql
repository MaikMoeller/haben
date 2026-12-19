-- Storno oder Rechnungskorrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben als Korrektur ohne Original
-- (#2911), wie die Gutschrift aus dem Altprogramm (#472). NOT VALID wie in 0057 und 0384: Bestand vor dem ersten Check wird
-- nicht nachgeprüft, neue und geänderte Zeilen schon.
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_corrects_original";--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_corrects_original" CHECK ("invoices"."kind" = 'rechnung' or "invoices"."corrects_id" is not null or ("invoices"."kind" = 'korrektur' and ("invoices"."lexoffice_voucher_id" is not null or "invoices"."external_source" is not null))) NOT VALID;