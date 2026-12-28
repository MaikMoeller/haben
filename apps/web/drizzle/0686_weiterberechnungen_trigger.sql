-- Weiterberechnungen aus Belegen (#1519): Offen sind sie änderbar und löschbar, jeder Stand steht im Audit-Log (Hash-Kette),
-- auch das Löschen; deshalb steht wie bei jeder Tabelle mit aufgezeichnetem Löschen eine Sperre gegen TRUNCATE davor
-- (0201, truncate.test.ts).

SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE TRIGGER document_recharges_audit AFTER INSERT OR UPDATE OR DELETE ON document_recharges
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER document_recharges_no_truncate BEFORE TRUNCATE ON document_recharges
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
-- Solange die festgeschriebene Rechnung gilt, ist die Weiterberechnung ganz gesperrt, wie ein abgerechneter Zeiteintrag
-- (0222). Mit dem Storno der Rechnung gilt sie wieder als offen.
CREATE FUNCTION haben_reject_billed_document_recharge() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM invoices i
     WHERE i.id = OLD.invoice_id
       AND i.locked_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM invoices s WHERE s.kind = 'storno' AND s.status = 'final' AND s.corrects_id = i.id)
  ) THEN
    RAISE EXCEPTION 'Weiterberechnung % ist auf einer festgeschriebenen Rechnung abgerechnet und unveränderlich', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_recharges_billed BEFORE UPDATE OR DELETE ON document_recharges
  FOR EACH ROW EXECUTE FUNCTION haben_reject_billed_document_recharge();