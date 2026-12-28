-- Ratenzahlung (#4065): Das Schreiben ist beim Kunden, darum bleibt die Vereinbarung wie eine Mahnung unveränderlich. Dazu kommen
-- nur „Rest fällig stellen“ (called_on) und „Aufheben“ (lifted_on), je einmal; aufgehoben ändert sich nichts mehr. Kein DELETE
-- und kein TRUNCATE. Die Tabelle liegt außerhalb jedes Siegels.
CREATE FUNCTION haben_installment_plan_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Die Ratenzahlung % lässt sich aufheben, aber nicht löschen', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.lifted_on IS NOT NULL
     OR (OLD.called_on IS NOT NULL AND NEW.called_on IS DISTINCT FROM OLD.called_on)
     OR to_jsonb(NEW) - ARRAY['called_on', 'lifted_on'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['called_on', 'lifted_on'] THEN
    RAISE EXCEPTION 'Die Ratenzahlung % ist unveränderlich', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER installment_plans_fixed BEFORE UPDATE OR DELETE ON installment_plans
  FOR EACH ROW EXECUTE FUNCTION haben_installment_plan_fixed();
--> statement-breakpoint
CREATE TRIGGER installment_plans_audit AFTER INSERT OR UPDATE OR DELETE ON installment_plans
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER installment_plans_no_truncate BEFORE TRUNCATE ON installment_plans
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();