-- Kontakte (#3830): Ein Kontakt, auf den nichts verweist, darf gelöscht werden. Nennt ihn ein Beleg, eine Rechnung, ein
-- Angebot, ein Mandat oder sonst eine Zeile, lehnt deren Fremdschlüssel das Löschen ab. Das Audit-Log hält jetzt auch das
-- Löschen mit dem letzten Stand fest. Die Sperre gegen TRUNCATE bleibt. Die Tabelle liegt außerhalb jedes Siegels.
-- contact_versions und ustid_bestaetigungen sind nur anhängbar: Ihre Zeilen bleiben als Nachweis stehen, wenn der Kontakt
-- geht, und verlieren deshalb den Fremdschlüssel. Ihre Sperren und ihr Abgleich mit dem Audit-Log bleiben.
ALTER TABLE "contact_versions" DROP CONSTRAINT "contact_versions_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "ustid_bestaetigungen" DROP CONSTRAINT "ustid_bestaetigungen_contact_id_contacts_id_fk";
--> statement-breakpoint
DROP TRIGGER contacts_no_delete ON contacts;
--> statement-breakpoint
DROP TRIGGER contacts_audit ON contacts;
--> statement-breakpoint
CREATE TRIGGER contacts_audit AFTER INSERT OR UPDATE OR DELETE ON contacts
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
