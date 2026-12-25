-- Auch das Konto eines Zahlungsdienstleisters lässt sich ausschließen (#2864), etwa ein versehentlich angelegtes. Es gilt dieselbe
-- Bedingung wie beim Bankkonto: keine wirksame Zuordnung, Verrechnung oder Ausbuchung eines Umsatzes. Sein Verrechnungskonto
-- bleibt vergeben, aufgehobene Buchungen darauf behalten so ihr Konto. Sonst wie in 0587.
CREATE OR REPLACE FUNCTION haben_check_bank_account_exclusion() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.excluded_at IS NOT NULL AND OLD.excluded_at IS NULL THEN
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
--> statement-breakpoint
-- Ein Privatkonto beim Zahlungsdienstleister hat kein eigenes Sachkonto. Der Wechsel des Zwecks ändert dort, worauf gebucht wird,
-- ohne dass sich eine Nummer ändern muss: Nach der ersten Buchung ist deshalb auch er fest. Sonst wie in 0566.
CREATE OR REPLACE FUNCTION haben_check_bank_account_ledger() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.ledger_index IS DISTINCT FROM OLD.ledger_index OR NEW.bank_ledger_index IS DISTINCT FROM OLD.bank_ledger_index
    OR NEW.card_clearing_account IS DISTINCT FROM OLD.card_clearing_account
    OR (NEW.provider IS NOT NULL AND NEW.purpose IS DISTINCT FROM OLD.purpose) THEN
    PERFORM 1 FROM bank_transactions WHERE bank_account_id = NEW.id ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM allocations a JOIN bank_transactions t ON t.id = a.transaction_id WHERE t.bank_account_id = NEW.id) THEN
      RAISE EXCEPTION 'Ein Umsatz des Kontos ist zugeordnet; das Sachkonto ist fest' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM bank_opening_balances WHERE bank_account_id = NEW.id) THEN
      RAISE EXCEPTION 'Das Konto hat einen Anfangsbestand; das Sachkonto ist fest' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER bank_accounts_geldkonto_fest ON bank_accounts;
--> statement-breakpoint
CREATE TRIGGER bank_accounts_geldkonto_fest BEFORE UPDATE OF ledger_index, bank_ledger_index, card_clearing_account, purpose ON bank_accounts
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_account_ledger();
