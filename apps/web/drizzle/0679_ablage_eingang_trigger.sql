-- Ablage der Eingangsdokumente (#1859): Ein- und Ausschalten gehört ins Protokoll wie die übrigen Angaben am Ziel
DROP TRIGGER archive_target_audit_update ON archive_target;
--> statement-breakpoint
CREATE TRIGGER archive_target_audit_update AFTER UPDATE OF url, file_field, header_name, ciphertext, fields, file, link_template, enabled, since, incoming, incoming_since ON archive_target
  FOR EACH ROW EXECUTE FUNCTION haben_audit();