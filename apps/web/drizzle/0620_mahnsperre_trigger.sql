-- Vom Mahnen ausgenommen (#4051): änderbar und löschbar, Setzen und Aufheben stehen im Audit-Log. Kein TRUNCATE, das liefe
-- am Audit-Log vorbei. Die Tabelle liegt außerhalb jedes Siegels.
CREATE TRIGGER dunning_holds_audit AFTER INSERT OR UPDATE OR DELETE ON dunning_holds
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER dunning_holds_no_truncate BEFORE TRUNCATE ON dunning_holds
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
