-- Wie 0491, dazu ist die Nummer am Beleg nach der ersten AfA fest wie der Beleg selbst
CREATE OR REPLACE FUNCTION haben_reject_booked_asset() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  booked boolean := EXISTS (SELECT 1 FROM asset_depreciations WHERE asset_id = OLD.id) OR OLD.opening_entry_id IS NOT NULL;
  last_booked smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF booked OR OLD.document_id IS NOT NULL THEN
      RAISE EXCEPTION 'Anlage % ist gebucht und kann nicht gelöscht werden', OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF booked AND (
    NEW.kind IS DISTINCT FROM OLD.kind OR NEW.method IS DISTINCT FROM OLD.method OR NEW.account IS DISTINCT FROM OLD.account
    OR NEW.acquisition_date IS DISTINCT FROM OLD.acquisition_date OR NEW.cost IS DISTINCT FROM OLD.cost
    OR NEW.useful_life_months IS DISTINCT FROM OLD.useful_life_months OR NEW.document_id IS DISTINCT FROM OLD.document_id
    OR NEW.document_asset_number IS DISTINCT FROM OLD.document_asset_number
    OR NEW.opening_date IS DISTINCT FROM OLD.opening_date OR NEW.opening_book_value IS DISTINCT FROM OLD.opening_book_value
    OR NEW.kost1_id IS DISTINCT FROM OLD.kost1_id OR NEW.kost2_id IS DISTINCT FROM OLD.kost2_id
    OR NEW.private_use IS DISTINCT FROM OLD.private_use
    OR NEW.degressive_rate IS DISTINCT FROM OLD.degressive_rate OR NEW.memo_value IS DISTINCT FROM OLD.memo_value
    -- Den Verweis auf die Eröffnungsbuchung setzt die App vor der ersten AfA; danach ist er fest, auch noch leer (0353)
    OR NEW.opening_entry_id IS DISTINCT FROM OLD.opening_entry_id
  ) THEN
    RAISE EXCEPTION 'Anlage % ist gebucht, die Berechnungsgrundlagen sind unveränderlich', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF booked THEN
    SELECT max(year) INTO last_booked FROM asset_depreciations WHERE asset_id = OLD.id;
  END IF;
  IF booked AND (
    NEW.linear_from_year IS DISTINCT FROM OLD.linear_from_year OR NEW.special_depreciation IS DISTINCT FROM OLD.special_depreciation
  ) THEN
    IF NEW.linear_from_year IS DISTINCT FROM OLD.linear_from_year
      AND (OLD.linear_from_year <= last_booked OR NEW.linear_from_year <= last_booked) THEN
      RAISE EXCEPTION 'Anlage %: Der Wechsel zur linearen AfA geht nur in ein Jahr nach %', OLD.id, last_booked USING ERRCODE = 'check_violation';
    END IF;
    IF (
      SELECT jsonb_agg(entry ORDER BY entry)
      FROM jsonb_array_elements(NEW.special_depreciation) AS entry
      WHERE (entry->>'year')::integer <= last_booked
    ) IS DISTINCT FROM (
      SELECT jsonb_agg(entry ORDER BY entry)
      FROM jsonb_array_elements(OLD.special_depreciation) AS entry
      WHERE (entry->>'year')::integer <= last_booked
    ) THEN
      RAISE EXCEPTION 'Anlage %: Sonder-AfA für bereits gebuchte Jahre ist unveränderlich', OLD.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF booked AND (
    NEW.disposal_date IS DISTINCT FROM OLD.disposal_date OR NEW.disposal_withdrawal IS DISTINCT FROM OLD.disposal_withdrawal
  ) AND (haben_wirtschaftsjahr(OLD.disposal_date) <= last_booked OR haben_wirtschaftsjahr(NEW.disposal_date) <= last_booked) THEN
    RAISE EXCEPTION 'Anlage %: Der Abgang geht nur in ein Jahr nach %', OLD.id, last_booked USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
