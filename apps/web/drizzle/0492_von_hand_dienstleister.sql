-- #2914: Umsätze von Hand auch bei Zahlungsdienstleistern. Der Eintrag braucht weiter einen Umsatz aus einem Import „hand“;
-- die Bedingung „Bankkonto“ aus 0442 entfällt, die Prüfung der Storno-Gegenzeile bleibt unverändert.
CREATE OR REPLACE FUNCTION haben_check_new_bank_manual_entry() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  neu bank_transactions%ROWTYPE;
  alt bank_transactions%ROWTYPE;
  original bank_manual_entries%ROWTYPE;
BEGIN
  SELECT t.* INTO neu FROM bank_transactions t
    JOIN bank_imports i ON i.id = t.import_id
   WHERE t.id = NEW.transaction_id AND i.format = 'hand';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ein Umsatz von Hand braucht einen Import „hand“' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO original FROM bank_manual_entries WHERE id = NEW.reverses_id;
    SELECT * INTO alt FROM bank_transactions WHERE id = original.transaction_id;
    IF original.reverses_id IS NOT NULL OR alt.bank_account_id <> neu.bank_account_id OR alt.amount + neu.amount <> 0
       OR alt.booking_date <> neu.booking_date OR alt.currency <> neu.currency THEN
      RAISE EXCEPTION 'Die Gegenzeile eines Stornos hebt genau einen eingetragenen Umsatz am selben Tag auf' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
