-- Webhooks: Anlegen, Löschen und Änderungen der Einstellung im Protokoll, das Secret nicht (haben_audit lässt ciphertext
-- weg); Fortsetzen unter neuer Adresse (haben_url) gibt die Zustellung frei und gehört deshalb dazu. Die Zustellungen und webhook_bezahlt sind Betriebsdaten wie backup_status und bekommen keinen Audit-Trigger.
CREATE TRIGGER webhooks_audit AFTER INSERT OR DELETE ON webhooks
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER webhooks_audit_update AFTER UPDATE OF url, events, description, enabled, ciphertext, haben_url ON webhooks
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER webhooks_no_truncate BEFORE TRUNCATE ON webhooks
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
