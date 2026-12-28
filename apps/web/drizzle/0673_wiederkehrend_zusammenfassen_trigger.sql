-- Zusammengefasste Vorlagen (#2462): jede Änderung steht im Audit-Log. Die Zeile folgt ihrer Rechnung; gelöscht wird sie
-- nur mit einem Entwurf (ON DELETE CASCADE).
CREATE TRIGGER recurring_invoice_merges_audit AFTER INSERT OR UPDATE OR DELETE ON recurring_invoice_merges
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER recurring_invoice_merges_no_truncate BEFORE TRUNCATE ON recurring_invoice_merges
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();