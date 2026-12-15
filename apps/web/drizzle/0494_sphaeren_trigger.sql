-- Sphären an KOST1 (#497): Das Journal hält nur die Kennung fest (journal_lines.kost1), der Sphärenbericht findet die
-- Sphäre über die Kostenstelle. Damit eine frühere Buchung dauerhaft in derselben Sphäre steht, bleibt die Sphäre wie
-- Kennung und Dimension ab dem Anlegen fest; eine andere Zuordnung heißt neue Kennung, die alte lässt sich archivieren.
-- Fester Suchpfad wie in 0455_audit_nur_trigger, weil CREATE OR REPLACE ihn sonst verwirft
-- (https://www.postgresql.org/docs/18/sql-createfunction.html). In audit_log, audit_chain oder seals schreibt die Funktion
-- nicht, also kein SECURITY DEFINER.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_cost_centers_fest() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.code IS DISTINCT FROM OLD.code OR NEW.dimension IS DISTINCT FROM OLD.dimension
    OR NEW.sphaere IS DISTINCT FROM OLD.sphaere THEN
    RAISE EXCEPTION 'Kennung, Dimension und Sphäre einer Kostenstelle bleiben fest; Kostenstellen können archiviert werden'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
