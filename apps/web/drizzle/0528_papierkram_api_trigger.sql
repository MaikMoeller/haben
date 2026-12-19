-- Der Papierkram-Zugang ist änderbar. haben_audit protokolliert Änderungen ohne den Chiffretext.
CREATE TRIGGER papierkram_connection_audit AFTER INSERT OR UPDATE OR DELETE ON papierkram_connection
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
-- TRUNCATE läuft an den Zeilentriggern vorbei.
CREATE TRIGGER papierkram_connection_no_truncate BEFORE TRUNCATE ON papierkram_connection
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
