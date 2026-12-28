-- Fahrtenbuch (#1092). Fahrzeuge bleiben änderbar, nur die Zuordnung steht ab dem ersten Eintrag fest. Fahrten und
-- Kilometerstände sind nur anhängbar und versiegelt; korrigiert wird mit einer Gegenzeile (reverses_id) und einer neuen Fahrt.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE FUNCTION haben_check_vehicle() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.assignment IS DISTINCT FROM OLD.assignment AND EXISTS (SELECT 1 FROM trips t WHERE t.vehicle_id = OLD.id) THEN
    RAISE EXCEPTION 'Fahrzeug % hat Einträge, die Zuordnung ist unveränderlich', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Ein Storno trägt die Angaben der Zeile, die es aufhebt, sonst stünde im Siegel etwas anderes als im Fahrtenbuch. Doppelt
-- stornieren verhindert der Eindeutigkeitsindex trips_reverses.
CREATE FUNCTION haben_check_trip_reversal() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  original trips;
BEGIN
  SELECT * INTO original FROM trips t WHERE t.id = NEW.reverses_id;
  IF original.reverses_id IS NOT NULL THEN
    RAISE EXCEPTION 'Zeile % ist selbst ein Storno', original.id USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) - ARRAY['id', 'reverses_id', 'created_at'] IS DISTINCT FROM to_jsonb(original) - ARRAY['id', 'reverses_id', 'created_at'] THEN
    RAISE EXCEPTION 'Das Storno weicht von der Zeile % ab', original.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vehicles_check BEFORE UPDATE ON vehicles
  FOR EACH ROW EXECUTE FUNCTION haben_check_vehicle();
--> statement-breakpoint
CREATE TRIGGER vehicles_audit AFTER INSERT OR UPDATE OR DELETE ON vehicles
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER vehicles_no_truncate BEFORE TRUNCATE ON vehicles
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER trips_check BEFORE INSERT ON trips
  FOR EACH ROW WHEN (NEW.reverses_id IS NOT NULL) EXECUTE FUNCTION haben_check_trip_reversal();
--> statement-breakpoint
CREATE TRIGGER trips_append_only BEFORE UPDATE OR DELETE ON trips
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER trips_audit AFTER INSERT ON trips
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER trips_no_truncate BEFORE TRUNCATE ON trips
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
  UNION ALL SELECT t.id, true FROM trips t WHERE $1 = 'trips';
END;
--> statement-breakpoint
CREATE TRIGGER trips_seal AFTER INSERT ON trips
  FOR EACH ROW EXECUTE FUNCTION haben_seal('trips');
--> statement-breakpoint
DO $$
DECLARE
  trips jsonb := jsonb_build_object('art', 'trips', 'tabelle', 'trips');
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_trips_1', trips);
  PERFORM haben_seal_format('trips', 'haben_doc_trips_1', haben_seal_paths('trips', trips));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
