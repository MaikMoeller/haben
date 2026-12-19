-- #2833: Altbestand einschließlich Entwürfen unverändert erhalten (§ 41 EStG, § 147 AO).
-- Ein CHECK allein könnte einen bisherigen Entwurf weder gegen Umwidmen noch gegen Löschen schützen.
CREATE FUNCTION haben_lohn_stufe_c_bestand() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'employees' THEN
    IF NEW.art = 'beschaeftigt' AND (TG_OP = 'INSERT' OR OLD.art <> NEW.art)
       OR TG_OP = 'UPDATE' AND OLD.art = 'beschaeftigt' AND NEW.art <> OLD.art THEN
      RAISE EXCEPTION 'Stufe C ist Altbestand. Bitte extern abrechnen.';
    END IF;
  ELSIF TG_TABLE_NAME = 'payslip_cancellations' THEN
    IF EXISTS (SELECT FROM payslips WHERE id = NEW.payslip_id AND stufe = 'C') THEN
      RAISE EXCEPTION 'Abrechnungen der Stufe C sind nur noch lesbar.';
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' AND OLD.stufe = 'C' THEN
      RAISE EXCEPTION 'Abrechnungen der Stufe C sind nur noch lesbar.';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.stufe = 'C' OR NEW.mitarbeiter #>> '{lohn,art}' = 'beschaeftigt'
       OR NEW.sv ->> 'personengruppe' = 'beschaeftigt'
       OR EXISTS (SELECT FROM employees WHERE id = NEW.employee_id AND art = 'beschaeftigt') THEN
      RAISE EXCEPTION 'Stufe C ist Altbestand. Bitte extern abrechnen.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER employees_stufe_c BEFORE INSERT OR UPDATE OF art ON employees
FOR EACH ROW EXECUTE FUNCTION haben_lohn_stufe_c_bestand();
--> statement-breakpoint
CREATE TRIGGER payslips_stufe_c BEFORE INSERT OR UPDATE OR DELETE ON payslips
FOR EACH ROW EXECUTE FUNCTION haben_lohn_stufe_c_bestand();
--> statement-breakpoint
CREATE TRIGGER payslip_cancellations_stufe_c BEFORE INSERT ON payslip_cancellations
FOR EACH ROW EXECUTE FUNCTION haben_lohn_stufe_c_bestand();
--> statement-breakpoint
-- Wie 0127, aber nach einem Wechsel von C zu A oder B vor dem Update darf ein archivierter
-- Entwurf den Lohnlauf nicht blockieren. Jede Festschreibung zählt weiterhin.
CREATE OR REPLACE FUNCTION haben_check_payslip() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM payslips p
     WHERE p.employee_id = NEW.employee_id AND p.year = NEW.year AND p.month = NEW.month AND p.id <> NEW.id
       AND (p.stufe <> 'C' OR p.locked_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM payslip_cancellations c WHERE c.payslip_id = p.id)
  ) THEN
    RAISE EXCEPTION 'Für Mitarbeiter % gibt es im Monat %/% schon eine Abrechnung', NEW.employee_id, NEW.month, NEW.year
      USING ERRCODE = 'unique_violation';
  END IF;
  IF NEW.replaces_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM payslips p JOIN payslip_cancellations c ON c.payslip_id = p.id
     WHERE p.id = NEW.replaces_id AND p.employee_id = NEW.employee_id AND p.year = NEW.year AND p.month = NEW.month
  ) THEN
    RAISE EXCEPTION 'Abrechnung % ist keine stornierte Abrechnung desselben Mitarbeiters und Monats', NEW.replaces_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
