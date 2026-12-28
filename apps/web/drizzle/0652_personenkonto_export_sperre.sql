-- Wie bisher (0172), dazu FOR SHARE (#4049): Hält ein Export eine Nummer fest, während jemand sie am Kontakt ändert, wartet
-- der zweite auf den ersten und sieht dann dessen Stand. Am Fremdschlüssel wartet eine solche Änderung nicht mehr, seit die
-- eindeutigen Indizes auf den Nummern nur vergebene umfassen.
CREATE OR REPLACE FUNCTION haben_datev_personenkonto_passt() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  aktuell integer;
BEGIN
  SELECT CASE NEW.rolle WHEN 'debitor' THEN debitor_nr ELSE kreditor_nr END INTO aktuell FROM contacts WHERE id = NEW.contact_id FOR SHARE;
  IF aktuell IS DISTINCT FROM NEW.nummer THEN
    RAISE EXCEPTION 'Personenkonto % passt nicht zum Kontakt %', NEW.nummer, NEW.contact_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
