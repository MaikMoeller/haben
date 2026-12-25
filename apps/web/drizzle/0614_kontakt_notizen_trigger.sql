-- Notizen am Kontakt (#2378): änderbar und löschbar, jede Fassung steht im Audit-Log. Kein TRUNCATE, das liefe am Audit-Log
-- vorbei. Die Tabelle liegt außerhalb jedes Siegels.
CREATE TRIGGER contact_notes_audit AFTER INSERT OR UPDATE OR DELETE ON contact_notes
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER contact_notes_no_truncate BEFORE TRUNCATE ON contact_notes
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
