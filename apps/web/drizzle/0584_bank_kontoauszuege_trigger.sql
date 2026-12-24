-- Kontoauszug als Datei mit seinen Umsätzen (#2546). Ein Entwurf ist änderbar und löschbar; festgeschrieben (locked_at)
-- bleibt er samt Umsätzen und ist versiegelt. Korrigiert wird mit einer Gegenzeile in bank_statement_cancellations: Erst
-- danach sind Datei und Umsätze wieder frei. Ein Eindeutigkeitsindex kennt das Storno nicht, deshalb prüfen Trigger unter
-- einer Sperre je Datei bzw. Umsatz; die nächste Abfrage sieht nach dem Warten den Stand des anderen Vorgangs.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE FUNCTION haben_check_bank_statement() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id OR NEW.sha256 IS DISTINCT FROM OLD.sha256 THEN
      RAISE EXCEPTION 'Konto und Datei des Kontoauszugs % stehen fest', OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ein Kontoauszug entsteht als Entwurf und wird danach festgeschrieben' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('haben:bank_statement_file:' || NEW.sha256, 0));
  IF EXISTS (SELECT 1 FROM bank_statements s WHERE s.sha256 = NEW.sha256
               AND NOT EXISTS (SELECT 1 FROM bank_statement_cancellations c WHERE c.statement_id = s.id)) THEN
    RAISE EXCEPTION 'Diese Datei hängt schon an einem Kontoauszug' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION haben_check_bank_statement_transaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  statement bank_statements;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Umsätze eines Kontoauszugs werden entfernt und neu zugeordnet, nicht geändert' USING ERRCODE = 'check_violation';
  END IF;
  -- FOR SHARE wartet auf ein gleichzeitiges Festschreiben und liest danach dessen Stand
  SELECT * INTO statement FROM bank_statements s
    WHERE s.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.statement_id ELSE NEW.statement_id END FOR SHARE;
  IF statement.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Kontoauszug % ist festgeschrieben, seine Umsätze sind unveränderlich', statement.id USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id AND t.bank_account_id = statement.bank_account_id) THEN
    RAISE EXCEPTION 'Umsatz % gehört nicht zum Konto des Kontoauszugs', NEW.transaction_id USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('haben:bank_statement_transaction:' || NEW.transaction_id, 0));
  IF EXISTS (SELECT 1 FROM bank_statement_transactions v WHERE v.transaction_id = NEW.transaction_id AND v.statement_id <> NEW.statement_id
               AND NOT EXISTS (SELECT 1 FROM bank_statement_cancellations c WHERE c.statement_id = v.statement_id)) THEN
    RAISE EXCEPTION 'Umsatz % steht schon auf einem anderen Kontoauszug', NEW.transaction_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Die App prüft dasselbe vorher mit verständlicher Meldung
CREATE FUNCTION haben_check_bank_statement_cancellation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bank_statements s WHERE s.id = NEW.statement_id AND s.locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Kontoauszug % ist nicht festgeschrieben und lässt sich nicht stornieren', NEW.statement_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bank_statements_check BEFORE INSERT OR UPDATE ON bank_statements
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_statement();
--> statement-breakpoint
CREATE TRIGGER bank_statements_locked BEFORE UPDATE OR DELETE ON bank_statements
  FOR EACH ROW EXECUTE FUNCTION haben_reject_locked();
--> statement-breakpoint
CREATE TRIGGER bank_statements_audit AFTER INSERT OR UPDATE OR DELETE ON bank_statements
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER bank_statements_no_truncate BEFORE TRUNCATE ON bank_statements
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER bank_statement_transactions_check BEFORE INSERT OR UPDATE OR DELETE ON bank_statement_transactions
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_statement_transaction();
--> statement-breakpoint
CREATE TRIGGER bank_statement_transactions_audit AFTER INSERT OR UPDATE OR DELETE ON bank_statement_transactions
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER bank_statement_transactions_no_truncate BEFORE TRUNCATE ON bank_statement_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER bank_statement_cancellations_check BEFORE INSERT ON bank_statement_cancellations
  FOR EACH ROW EXECUTE FUNCTION haben_check_bank_statement_cancellation();
--> statement-breakpoint
CREATE TRIGGER bank_statement_cancellations_append_only BEFORE UPDATE OR DELETE ON bank_statement_cancellations
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER bank_statement_cancellations_audit AFTER INSERT ON bank_statement_cancellations
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER bank_statement_cancellations_no_truncate BEFORE TRUNCATE ON bank_statement_cancellations
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
-- Zwei neue Arten im Siegel (docs/entwicklung.md, „Versiegelte Tabellen ändern“): der festgeschriebene Auszug mit seinen
-- Umsätzen und sein Storno.
SELECT haben_migration_begin();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_seal_rows(kind text) RETURNS TABLE (id uuid, fest boolean)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT t.id, t.locked_at IS NOT NULL FROM journal_entries t WHERE $1 = 'journal_entries'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM invoices t WHERE $1 = 'invoices'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM documents t WHERE $1 = 'documents'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM vat_returns t WHERE $1 = 'vat_returns'
  UNION ALL SELECT t.id, true FROM cash_entries t WHERE $1 = 'cash_entries'
  UNION ALL SELECT t.id, true FROM allocations t WHERE $1 = 'allocations'
  UNION ALL SELECT t.id, true FROM pauschalen t WHERE $1 = 'pauschalen'
  UNION ALL SELECT t.id, true FROM asset_depreciations t WHERE $1 = 'asset_depreciations'
  UNION ALL SELECT t.id, true FROM document_cancellations t WHERE $1 = 'document_cancellations'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM payslips t WHERE $1 = 'payslips'
  UNION ALL SELECT t.id, true FROM payslip_cancellations t WHERE $1 = 'payslip_cancellations'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM quotes t WHERE $1 = 'quotes'
  UNION ALL SELECT t.id, EXISTS (SELECT 1 FROM asset_depreciations d WHERE d.asset_id = t.id) OR t.opening_entry_id IS NOT NULL
              FROM assets t WHERE $1 = 'assets'
  UNION ALL SELECT t.id, true FROM leased_vehicle_years t WHERE $1 = 'leased_vehicle_years'
  UNION ALL SELECT t.id, t.locked_at IS NOT NULL FROM bank_statements t WHERE $1 = 'bank_statements'
  UNION ALL SELECT t.id, true FROM bank_statement_cancellations t WHERE $1 = 'bank_statement_cancellations';
END;
--> statement-breakpoint
CREATE TRIGGER bank_statements_seal AFTER UPDATE OF locked_at ON bank_statements
  FOR EACH ROW WHEN (OLD.locked_at IS NULL AND NEW.locked_at IS NOT NULL) EXECUTE FUNCTION haben_seal('bank_statements');
--> statement-breakpoint
CREATE TRIGGER bank_statement_cancellations_seal AFTER INSERT ON bank_statement_cancellations
  FOR EACH ROW EXECUTE FUNCTION haben_seal('bank_statement_cancellations');
--> statement-breakpoint
DO $$
DECLARE
  statements jsonb := jsonb_build_object('art', 'bank_statements', 'tabelle', 'bank_statements', 'teile', jsonb_build_array(
    jsonb_build_object('tabelle', 'bank_statement_transactions', 'fk', 'statement_id', 'reihenfolge', jsonb_build_array('transaction_id'))));
  cancellations jsonb := jsonb_build_object('art', 'bank_statement_cancellations', 'tabelle', 'bank_statement_cancellations');
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_bank_statements_1', statements);
  PERFORM haben_seal_format('bank_statements', 'haben_doc_bank_statements_1', haben_seal_paths('bank_statements', statements));
  EXECUTE haben_seal_builder_sql('haben_doc_bank_statement_cancellations_1', cancellations);
  PERFORM haben_seal_format('bank_statement_cancellations', 'haben_doc_bank_statement_cancellations_1',
    haben_seal_paths('bank_statement_cancellations', cancellations));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
