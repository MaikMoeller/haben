-- Bankkonto stilllegen (#2899): Ein Konto, das bei der Bank aufgelöst ist, bekommt seinen letzten Tag (closed_on). Nach diesem
-- Tag entsteht auf dem Konto kein Umsatz mehr, weder aus einer Datei noch aus einem Abruf oder von Hand. Der Server kürzt eine
-- Datei vorher und sagt es; die Trigger sichern die Regel gegen einen gleichzeitigen Import: Der Umsatz sperrt die Zeile des
-- Kontos (FOR SHARE) und wartet damit auf ein laufendes Stilllegen, das Stilllegen wartet umgekehrt auf laufende Importe und
-- sieht deren Umsätze. Ob noch ein Umsatz offen ist, prüft nur der Server: Eine später aufgehobene Zuordnung darf einen Umsatz
-- wieder öffnen. Wer in derselben Transaktion einen Umsatz einfügt und das Konto ändert, sperrt das Konto zuerst mit FOR UPDATE
-- (lockStatementAccount, kontoFuerEintrag); sonst verklemmen sich zwei solche Transaktionen an FOR SHARE.
-- Ausgeschlossen (0196) und stillgelegt zugleich gibt es nicht, auch nicht beim Anlegen. Nichts wird gelöscht; der Schritt steht über den
-- Audit-Trigger von bank_accounts im Änderungsprotokoll.

SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE FUNCTION haben_check_bank_account_closure() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.closed_on IS NOT NULL AND NEW.excluded_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ein ausgeschlossenes Konto lässt sich nicht stilllegen, ein stillgelegtes nicht ausschließen' USING ERRCODE = 'check_violation';
  END IF;
  -- Ein neues Konto hat noch keinen Umsatz
  IF TG_OP = 'UPDATE' THEN
    IF NEW.closed_on IS NOT NULL AND NEW.closed_on IS DISTINCT FROM OLD.closed_on
      AND EXISTS (SELECT 1 FROM bank_transactions WHERE bank_account_id = NEW.id AND booking_date > NEW.closed_on) THEN
      RAISE EXCEPTION 'Nach dem Tag der Stilllegung gibt es Umsätze des Kontos' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bank_accounts_closure BEFORE INSERT OR UPDATE OF closed_on, excluded_at ON bank_accounts
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_account_closure();
--> statement-breakpoint
CREATE FUNCTION haben_check_bank_transaction_account_open() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  letzter_tag date;
BEGIN
  SELECT closed_on INTO letzter_tag FROM bank_accounts WHERE id = NEW.bank_account_id FOR SHARE;
  IF NEW.booking_date > letzter_tag THEN
    RAISE EXCEPTION 'Das Konto ist seit dem % stillgelegt', to_char(letzter_tag, 'DD.MM.YYYY') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bank_transactions_konto_laeuft BEFORE INSERT ON bank_transactions
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_transaction_account_open();
