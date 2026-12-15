-- Gemietete und geleaste Fahrzeuge (#3085). Nach der ersten Buchung stehen die Grundlagen der Privatnutzung fest wie bei
-- einer Anlage (haben_reject_booked_asset, 0342): Listenpreis, Antrieb, Satz, Umsatzsteuer, „Leasing ab“ und „In Haben ab“.
-- Das Ende geht nur in ein Jahr nach dem letzten gebuchten, und ein gebuchtes Fahrzeug bleibt.
-- Alle Migrationen laufen in einer Transaktion; der Akteur einer früheren gilt hier nicht sicher (0486 setzt ihn zurück).
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE FUNCTION haben_reject_booked_vehicle() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  last_booked smallint := (SELECT max(y.year) FROM leased_vehicle_years y WHERE y.vehicle_id = OLD.id);
BEGIN
  IF last_booked IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Fahrzeug % ist gebucht und kann nicht gelöscht werden', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.list_price IS DISTINCT FROM OLD.list_price OR NEW.drive IS DISTINCT FROM OLD.drive
    OR NEW.rate IS DISTINCT FROM OLD.rate OR NEW.vat IS DISTINCT FROM OLD.vat OR NEW.lease_start IS DISTINCT FROM OLD.lease_start
    OR NEW.opening_date IS DISTINCT FROM OLD.opening_date OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Fahrzeug % ist gebucht, die Grundlagen der Privatnutzung sind unveränderlich', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.lease_end IS DISTINCT FROM OLD.lease_end
    AND (extract(year FROM OLD.lease_end) <= last_booked OR extract(year FROM NEW.lease_end) <= last_booked) THEN
    RAISE EXCEPTION 'Fahrzeug % ist bis % gebucht; das Ende geht nur in ein späteres Jahr', OLD.id, last_booked USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER leased_vehicles_audit AFTER INSERT OR UPDATE OR DELETE ON leased_vehicles
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER leased_vehicles_booked BEFORE UPDATE OR DELETE ON leased_vehicles
  FOR EACH ROW EXECUTE FUNCTION haben_reject_booked_vehicle();
--> statement-breakpoint
CREATE TRIGGER leased_vehicles_no_truncate BEFORE TRUNCATE ON leased_vehicles
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER leased_vehicle_years_append_only BEFORE UPDATE OR DELETE ON leased_vehicle_years
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER leased_vehicle_years_audit AFTER INSERT ON leased_vehicle_years
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER leased_vehicle_years_no_truncate BEFORE TRUNCATE ON leased_vehicle_years
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
-- Neue Art im Siegel (docs/entwicklung.md, „Versiegelte Tabellen ändern“): das gebuchte Jahr mit den festen Grundlagen
-- seines Fahrzeugs, das Ende nur, wenn es bis in dieses Jahr reicht (danach lässt es sich noch ändern, wie der Abgang einer
-- Anlage in asset_depreciations). Bezeichnung und Notiz bleiben änderbar und stehen nicht darin.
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
  UNION ALL SELECT t.id, true FROM leased_vehicle_years t WHERE $1 = 'leased_vehicle_years';
END;
--> statement-breakpoint
CREATE TRIGGER leased_vehicle_years_seal AFTER INSERT ON leased_vehicle_years
  FOR EACH ROW EXECUTE FUNCTION haben_seal('leased_vehicle_years');
--> statement-breakpoint
DO $$ BEGIN EXECUTE haben_seal_builder_sql('haben_doc_leased_vehicle_years_1', jsonb_build_object(
  'art', 'leased_vehicle_years', 'tabelle', 'leased_vehicle_years', 'zusatz', jsonb_build_object('leased_vehicles', $s$
    SELECT jsonb_build_object('list_price', v.list_price, 'drive', v.drive, 'rate', v.rate, 'vat', v.vat, 'lease_start', v.lease_start,
             'opening_date', v.opening_date, 'lease_end', CASE WHEN extract(year FROM v.lease_end) <= y.year THEN v.lease_end END)
      FROM leased_vehicle_years y JOIN leased_vehicles v ON v.id = y.vehicle_id WHERE y.id = $1$s$))); END $$;
--> statement-breakpoint
SELECT haben_seal_format('leased_vehicle_years', 'haben_doc_leased_vehicle_years_1', haben_seal_paths('leased_vehicle_years', '{}'));
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
