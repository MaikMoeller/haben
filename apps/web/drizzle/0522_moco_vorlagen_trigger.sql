-- Übernahme der wiederkehrenden Zusatzleistungen aus MOCO im Audit-Log, wie fastbill_recurring_templates (0302).
CREATE TRIGGER moco_recurring_templates_audit AFTER INSERT OR UPDATE OR DELETE ON moco_recurring_templates
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
-- TRUNCATE ginge am Audit-Log vorbei (0201)
CREATE TRIGGER moco_recurring_templates_no_truncate BEFORE TRUNCATE ON moco_recurring_templates
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
