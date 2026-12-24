-- Konto mit aufgehobenen Buchungen ausschließen (#580): Gesperrt ist der Ausschluss nur noch, solange eine Zuordnung,
-- Verrechnung oder Ausbuchung eines Umsatzes des Kontos wirksam ist, also eine Zeile ohne reverses_id ohne Gegenzeile.
-- Es zählt die Gegenzeile, nicht die Summe: Eine Aufteilung kann sich zu 0 summieren und trotzdem gelten. Sonst wie in 0196,
-- auch die Sperre der Umsätze gegen eine gleichzeitige Zuordnung. CREATE OR REPLACE verwirft den Suchpfad aus 0455, er
-- steht deshalb wieder dabei.
CREATE OR REPLACE FUNCTION haben_check_bank_account_exclusion() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.excluded_at IS NOT NULL AND OLD.excluded_at IS NULL THEN
    IF NEW.purpose = 'zahlungsdienstleister' THEN
      RAISE EXCEPTION 'Ein Zahlungsdienstleister lässt sich nicht ausschließen' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM bank_transactions WHERE bank_account_id = NEW.id ORDER BY id FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM allocations a JOIN bank_transactions t ON t.id = a.transaction_id
       WHERE t.bank_account_id = NEW.id AND a.reverses_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM allocations r WHERE r.reverses_id = a.id)
    ) THEN
      RAISE EXCEPTION 'Ein Umsatz des Kontos ist noch zugeordnet' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM bank_neutralizations n JOIN bank_transactions t ON t.id IN (n.transaction_id, n.counter_transaction_id)
       WHERE t.bank_account_id = NEW.id AND n.reverses_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM bank_neutralizations r WHERE r.reverses_id = n.id)
    ) THEN
      RAISE EXCEPTION 'Ein Umsatz des Kontos ist noch verrechnet' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM write_offs w JOIN bank_transactions t ON t.id = w.transaction_id
       WHERE t.bank_account_id = NEW.id AND w.reverses_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM write_offs r WHERE r.reverses_id = w.id)
    ) THEN
      RAISE EXCEPTION 'Zu einem Umsatz des Kontos gibt es noch eine Ausbuchung' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
