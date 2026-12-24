-- Ansprechpartner (#3832): Eine Person, die auf keinem Beleg steht, darf gelöscht werden. Nennt ein Angebot oder eine
-- Rechnung sie, auch ein Entwurf, lehnt deren Fremdschlüssel (0206) das Löschen ab; festgeschriebene Belege tragen
-- ohnehin ihren Stand im Käufer. Das Audit-Log hält jetzt auch das Löschen mit dem letzten Stand fest. Die Sperre gegen
-- TRUNCATE bleibt. Die Tabelle liegt außerhalb jedes Siegels.
DROP TRIGGER contact_persons_no_delete ON contact_persons;
--> statement-breakpoint
DROP TRIGGER contact_persons_audit ON contact_persons;
--> statement-breakpoint
CREATE TRIGGER contact_persons_audit AFTER INSERT OR UPDATE OR DELETE ON contact_persons
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
