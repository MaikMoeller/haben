-- Geplanter Versand (#4062): änderbar, jede Fassung steht im Audit-Log. Kein TRUNCATE, das liefe am Audit-Log vorbei.
-- Die Tabelle liegt außerhalb jedes Siegels.
CREATE TRIGGER scheduled_mails_audit AFTER INSERT OR UPDATE OR DELETE ON scheduled_mails
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER scheduled_mails_no_truncate BEFORE TRUNCATE ON scheduled_mails
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
