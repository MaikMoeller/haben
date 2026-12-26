-- Anhänge an der Vorlage einer wiederkehrenden Rechnung (#2165): frei änderbar wie die Vorlage; jede Änderung steht im
-- Audit-Log. Gesperrt sind erst die Kopien an festgeschriebenen Rechnungen (invoice_attachments_locked, 0125).
CREATE TRIGGER recurring_invoice_attachments_audit AFTER INSERT OR UPDATE OR DELETE ON recurring_invoice_attachments
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER recurring_invoice_attachments_no_truncate BEFORE TRUNCATE ON recurring_invoice_attachments
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
