-- Momentaufnahmen der Liquiditätsvorschau (#2539): Haben legt sie an und löscht sie nach zwei Jahren, geändert wird
-- keine. Die Tabelle liegt außerhalb jedes Siegels.
CREATE TRIGGER liquidity_snapshots_no_update BEFORE UPDATE ON liquidity_snapshots
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER liquidity_snapshots_audit AFTER INSERT OR DELETE ON liquidity_snapshots
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER liquidity_snapshots_no_truncate BEFORE TRUNCATE ON liquidity_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
