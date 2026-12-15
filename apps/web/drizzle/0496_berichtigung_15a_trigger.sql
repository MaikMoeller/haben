-- Berichtigung nach § 15a UStG je Jahr (#3144) bleibt änderbar, jede Änderung steht im Audit-Log; nur anhängbar ist sie nicht.
CREATE TRIGGER input_tax_adjustments_audit AFTER INSERT OR UPDATE OR DELETE ON input_tax_adjustments
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER input_tax_adjustments_no_truncate BEFORE TRUNCATE ON input_tax_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
