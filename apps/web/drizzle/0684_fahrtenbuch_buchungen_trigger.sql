-- Gebuchter Privatanteil nach dem Fahrtenbuch (#1092): nur anhängbar und versiegelt; aufgehoben wird mit einer Gegenzeile
-- (reverses_id) und der Gegenbuchung im Journal.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
-- Ein Storno trägt die Angaben der Zeile, die es aufhebt, und ihre Beträge mit umgekehrtem Vorzeichen: Die Summe der Zeilen
-- ist dann, was gebucht ist. Doppelt stornieren verhindert der Eindeutigkeitsindex trip_log_postings_reverses.
CREATE FUNCTION haben_check_trip_log_posting_reversal() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  original trip_log_postings;
  eigene text[] := ARRAY['id', 'reverses_id', 'entry_id', 'created_at', 'withdrawal', 'vat_base', 'vat'];
BEGIN
  SELECT * INTO original FROM trip_log_postings t WHERE t.id = NEW.reverses_id;
  IF original.reverses_id IS NOT NULL THEN
    RAISE EXCEPTION 'Zeile % ist selbst ein Storno', original.id USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) - eigene IS DISTINCT FROM to_jsonb(original) - eigene
    OR (NEW.withdrawal, NEW.vat_base, NEW.vat) IS DISTINCT FROM (-original.withdrawal, -original.vat_base, -original.vat) THEN
    RAISE EXCEPTION 'Das Storno weicht von der Zeile % ab', original.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER trip_log_postings_check BEFORE INSERT ON trip_log_postings
  FOR EACH ROW WHEN (NEW.reverses_id IS NOT NULL) EXECUTE FUNCTION haben_check_trip_log_posting_reversal();
--> statement-breakpoint
CREATE TRIGGER trip_log_postings_append_only BEFORE UPDATE OR DELETE ON trip_log_postings
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER trip_log_postings_audit AFTER INSERT ON trip_log_postings
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER trip_log_postings_no_truncate BEFORE TRUNCATE ON trip_log_postings
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
-- Neue Art im Siegel (docs/entwicklung.md, „Versiegelte Tabellen ändern“): jede Zeile, auch das Storno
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
  UNION ALL SELECT t.id, true FROM bank_statement_cancellations t WHERE $1 = 'bank_statement_cancellations'
  UNION ALL SELECT t.id, true FROM trips t WHERE $1 = 'trips'
  UNION ALL SELECT t.id, true FROM trip_log_postings t WHERE $1 = 'trip_log_postings';
END;
--> statement-breakpoint
CREATE TRIGGER trip_log_postings_seal AFTER INSERT ON trip_log_postings
  FOR EACH ROW EXECUTE FUNCTION haben_seal('trip_log_postings');
--> statement-breakpoint
DO $$
DECLARE
  buchungen jsonb := jsonb_build_object('art', 'trip_log_postings', 'tabelle', 'trip_log_postings');
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_trip_log_postings_1', buchungen);
  PERFORM haben_seal_format('trip_log_postings', 'haben_doc_trip_log_postings_1', haben_seal_paths('trip_log_postings', buchungen));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);