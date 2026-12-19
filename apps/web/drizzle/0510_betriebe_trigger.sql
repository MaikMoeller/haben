-- Mehrere Betriebe an KOST1 (#484): Eine Buchungszeile trägt nur die KOST1-Kennung (journal_lines.kost1), der Bericht findet den
-- Betrieb über die Kostenstelle. Damit eine frühere Buchung dauerhaft im selben Betrieb steht, bleibt der Betrieb wie Kennung,
-- Dimension und Sphäre ab dem Anlegen fest; eine andere Zuordnung heißt neue Kennung, die alte lässt sich archivieren.
-- Fester Suchpfad wie in 0494, weil CREATE OR REPLACE ihn sonst verwirft; die Funktionen schreiben nicht in audit_log,
-- audit_chain oder seals, also kein SECURITY DEFINER.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_cost_centers_fest() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.code IS DISTINCT FROM OLD.code OR NEW.dimension IS DISTINCT FROM OLD.dimension
    OR NEW.sphaere IS DISTINCT FROM OLD.sphaere OR NEW.betrieb_id IS DISTINCT FROM OLD.betrieb_id THEN
    RAISE EXCEPTION 'Kennung, Dimension, Sphäre und Betrieb einer Kostenstelle bleiben fest; Kostenstellen können archiviert werden'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Betriebe lassen sich nicht löschen: Kostenstellen verweisen auf sie, und die Aufgabe eines Betriebs kommt als eigenes Datum
CREATE FUNCTION haben_betriebe_fest() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Ein Betrieb lässt sich nicht löschen' USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER betriebe_fest BEFORE DELETE ON betriebe
  FOR EACH ROW EXECUTE FUNCTION haben_betriebe_fest();
--> statement-breakpoint
CREATE TRIGGER betriebe_no_truncate BEFORE TRUNCATE ON betriebe
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER betriebe_audit AFTER INSERT OR UPDATE ON betriebe
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
