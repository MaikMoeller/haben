-- Wirtschaftsjahr (#2880, Teil von #701): Die Funktionen, die das Kalenderjahr fest einbauen, lesen den Beginnmonat
-- aus company.wirtschaftsjahr_beginn (0490). Das Jahr eines Wirtschaftsjahres ist das Kalenderjahr, in dem es endet
-- (§ 4a Abs. 2 Nr. 2 EStG, § 7 Abs. 4 Satz 2 KStG); bei Beginn Oktober ist 2026 der 01.10.2025 bis 30.09.2026. Ein
-- Rumpfwirtschaftsjahr nach der Gründung endet am selben Tag wie das volle, hat also dasselbe Jahr; die Datenbank braucht
-- deshalb nur den Monat. packages/core/src/wirtschaftsjahr.ts rechnet dasselbe für die App.
-- Mit 1 (Vorgabe, jede bestehende Firma) rechnet jede Funktion genau wie vorher: haben_wirtschaftsjahr ist dann
-- extract(year …), haben_wirtschaftsjahr_von(y) ist make_date(y, 1, 1). Prüfwerte abgeschlossener Jahre und Siegel bleiben
-- gleich (migrate-wirtschaftsjahr.test.ts). Der Monat ist ab der ersten Buchung oder dem ersten Abschluss fest, wie die
-- Rechtsform (0440); sonst gehörten gebuchte oder abgeschlossene Tage nachträglich zu einem anderen Jahr. Im
-- Kalenderjahr bleibt haben_check_company_settings (0457, Wechsel von Kontenrahmen und Versteuerung).
-- Die Triggerfunktionen bekommen den festen Suchpfad wie in 0455_audit_nur_trigger; CREATE OR REPLACE verwirft ihn sonst
-- (https://www.postgresql.org/docs/18/sql-createfunction.html). In audit_log, audit_chain oder seals schreibt keine, also
-- kein SECURITY DEFINER. haben_year_digest und haben_seal_digest behalten ihre Einstellungen aus 0098 und 0353.
-- Neue Siegel für asset_depreciations (0480) und leased_vehicle_years (0488) nutzen je Format 2 mit haben_wirtschaftsjahr.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
-- Monat, in dem das Wirtschaftsjahr beginnt; ohne Firmendaten das Kalenderjahr
CREATE FUNCTION haben_wirtschaftsjahr_beginn() RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT wirtschaftsjahr_beginn FROM company WHERE id = 1), 1)::integer
$$;
--> statement-breakpoint
-- Jahr des Wirtschaftsjahres, in dem d liegt: das Kalenderjahr seines Endes. Ab dem Beginnmonat gehört ein Tag zum
-- Wirtschaftsjahr, das im folgenden Kalenderjahr endet.
CREATE FUNCTION haben_wirtschaftsjahr(d date) RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT extract(year FROM d)::integer + (m > 1 AND extract(month FROM d) >= m)::integer
    FROM (SELECT haben_wirtschaftsjahr_beginn() AS m) b
$$;
--> statement-breakpoint
-- Erster Tag des Wirtschaftsjahres y; es endet am Tag vor haben_wirtschaftsjahr_von(y + 1)
CREATE FUNCTION haben_wirtschaftsjahr_von(y integer) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT make_date(y - (m > 1)::integer, m, 1) FROM (SELECT haben_wirtschaftsjahr_beginn() AS m) b
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_year_digest(y integer, OUT entries integer, OUT digest text)
LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer,
         encode(sha256(convert_to(coalesce(string_agg(
           e.id::text || ':' || haben_seal_digest('journal_entries', e.id, coalesce(s.columns, haben_seal_columns('journal_entries'))),
           ',' ORDER BY e.date, e.id), ''), 'UTF8')), 'hex')
    FROM journal_entries e
    LEFT JOIN seals s ON s.table_name = 'journal_entries' AND s.row_id = e.id
   WHERE e.date >= haben_wirtschaftsjahr_von(y) AND e.date < haben_wirtschaftsjahr_von(y + 1)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_check_year_open() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM haben_lock_audit_chain();
  IF EXISTS (SELECT 1 FROM year_closings WHERE year = haben_wirtschaftsjahr(NEW.date)) THEN
    RAISE EXCEPTION 'Das Jahr % ist abgeschlossen; Buchungen mit Datum darin sind nicht mehr möglich.', haben_wirtschaftsjahr(NEW.date)
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Wie 0407, nur das Jahr des Abgangs ist sein Wirtschaftsjahr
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
--> statement-breakpoint
-- Wie 0488, nur das Jahr des Leasingendes ist sein Wirtschaftsjahr
CREATE OR REPLACE FUNCTION haben_reject_booked_vehicle() RETURNS trigger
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
    AND (haben_wirtschaftsjahr(OLD.lease_end) <= last_booked OR haben_wirtschaftsjahr(NEW.lease_end) <= last_booked) THEN
    RAISE EXCEPTION 'Fahrzeug % ist bis % gebucht; das Ende geht nur in ein späteres Jahr', OLD.id, last_booked USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Wie 0353, nur das Jahr des Abgangs im Teil der AfA ist sein Wirtschaftsjahr, wie in haben_reject_booked_asset
CREATE OR REPLACE FUNCTION haben_seal_digest(tbl text, rid uuid, cols jsonb) RETURNS text
LANGUAGE plpgsql STABLE
SET TimeZone = 'UTC' SET bytea_output = 'hex' SET IntervalStyle = 'postgres' SET extra_float_digits = 1
AS $$
DECLARE
  content jsonb;
BEGIN
  CASE tbl
    WHEN 'journal_entries' THEN
      content := jsonb_build_object(
        'journal_entries', (SELECT haben_pick(to_jsonb(e), cols -> 'journal_entries') FROM journal_entries e WHERE e.id = rid),
        'journal_lines', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(l), cols -> 'journal_lines') ORDER BY l.id), '[]'::jsonb)
                            FROM journal_lines l WHERE l.entry_id = rid));
    WHEN 'invoices' THEN
      content := jsonb_build_object(
        'invoices', (SELECT haben_pick(to_jsonb(i), cols -> 'invoices') FROM invoices i WHERE i.id = rid),
        'invoice_lines', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(l), cols -> 'invoice_lines') ORDER BY l.id), '[]'::jsonb)
                            FROM invoice_lines l WHERE l.invoice_id = rid),
        'invoice_taxes', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(t), cols -> 'invoice_taxes') ORDER BY t.rate), '[]'::jsonb)
                            FROM invoice_taxes t WHERE t.invoice_id = rid))
        -- Nur Siegel ab 0125 kennen die Anhänge; ältere Siegel ergeben so denselben Inhalt wie bisher
        || CASE WHEN cols ? 'invoice_attachments' THEN jsonb_build_object(
             'invoice_attachments', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(a), cols -> 'invoice_attachments') ORDER BY a.id), '[]'::jsonb)
                                       FROM invoice_attachments a WHERE a.invoice_id = rid))
           ELSE '{}'::jsonb END;
    WHEN 'documents' THEN
      content := jsonb_build_object(
        'documents', (SELECT haben_pick(to_jsonb(d), cols -> 'documents') FROM documents d WHERE d.id = rid),
        'document_amounts', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(a), cols -> 'document_amounts') ORDER BY a.id), '[]'::jsonb)
                               FROM document_amounts a WHERE a.document_id = rid));
      -- Aufteilung (#271) nur in Siegeln, deren Spaltenliste sie nennt: Ältere Siegel behalten ihren Hash
      IF cols ? 'document_splits' THEN
        content := content || jsonb_build_object(
          'document_splits', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(s), cols -> 'document_splits') ORDER BY s.position), '[]'::jsonb)
                                FROM document_splits s WHERE s.document_id = rid));
      END IF;
    WHEN 'vat_returns' THEN
      content := jsonb_build_object(
        'vat_returns', (SELECT haben_pick(to_jsonb(v), cols -> 'vat_returns') FROM vat_returns v WHERE v.id = rid));
      -- Abgabevermerk nur in Siegeln, deren Spaltenliste ihn nennt: Ältere Siegel behalten ihren Hash
      IF cols ? 'vat_return_filings' THEN
        content := content || jsonb_build_object(
          'vat_return_filings', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(f), cols -> 'vat_return_filings') ORDER BY f.id), '[]'::jsonb)
                                   FROM vat_return_filings f WHERE f.vat_return_id = rid));
      END IF;
    WHEN 'cash_entries' THEN
      content := jsonb_build_object(
        'cash_entries', (SELECT haben_pick(to_jsonb(c), cols -> 'cash_entries') FROM cash_entries c WHERE c.id = rid));
    WHEN 'allocations' THEN
      content := jsonb_build_object(
        'allocations', (SELECT haben_pick(to_jsonb(a), cols -> 'allocations') FROM allocations a WHERE a.id = rid));
    WHEN 'pauschalen' THEN
      content := jsonb_build_object(
        'pauschalen', (SELECT haben_pick(to_jsonb(p), cols -> 'pauschalen') FROM pauschalen p WHERE p.id = rid));
    WHEN 'asset_depreciations' THEN
      content := jsonb_build_object(
        'asset_depreciations', (SELECT haben_pick(to_jsonb(d), cols -> 'asset_depreciations') FROM asset_depreciations d WHERE d.id = rid));
      -- Werte der Anlage bis zum Jahr dieser AfA, so wie die Sperre sie ab der Buchung festhält: Sonder-AfA bis zu diesem Jahr,
      -- Abgang samt Entnahme und Wechsel zur linearen AfA, wenn sie in diesem Jahr oder früher liegen. Spätere Jahre bleiben
      -- änderbar und gehen nicht ein. Nur Siegel ab 0353 kennen den Teil; ältere behalten ihren Hash.
      -- Die Spalte erzwingt keine Form: Ist sie keine Liste oder ein Eintrag ohne Jahr als Zahl, geht sie ganz bzw. der
      -- Eintrag ein. Das weicht vom Siegel ab und ist ein Befund statt eines Abbruchs der ganzen Prüfung (wie #1716).
      IF cols ? 'assets' THEN
        content := content || jsonb_build_object('assets', (
          SELECT haben_pick(jsonb_build_object(
                   'special_depreciation', CASE WHEN jsonb_typeof(a.special_depreciation) = 'array' THEN
                     (SELECT coalesce(jsonb_agg(e ORDER BY e), '[]'::jsonb)
                        FROM jsonb_array_elements(a.special_depreciation) e
                       WHERE CASE WHEN coalesce(e ->> 'year', '') ~ '^[0-9]{1,4}$' THEN (e ->> 'year')::integer <= d.year
                                  ELSE true END)
                     ELSE a.special_depreciation END,
                   'disposal_date', CASE WHEN haben_wirtschaftsjahr(a.disposal_date) <= d.year THEN a.disposal_date END,
                   'disposal_withdrawal', CASE WHEN haben_wirtschaftsjahr(a.disposal_date) <= d.year THEN a.disposal_withdrawal END,
                   'linear_from_year', CASE WHEN a.linear_from_year <= d.year THEN a.linear_from_year END),
                 cols -> 'assets')
            FROM asset_depreciations d JOIN assets a ON a.id = d.asset_id WHERE d.id = rid));
      END IF;
    WHEN 'document_cancellations' THEN
      content := jsonb_build_object(
        'document_cancellations', (SELECT haben_pick(to_jsonb(c), cols -> 'document_cancellations') FROM document_cancellations c WHERE c.id = rid));
    WHEN 'payslips' THEN
      content := jsonb_build_object(
        'payslips', (SELECT haben_pick(to_jsonb(p), cols -> 'payslips') FROM payslips p WHERE p.id = rid));
    WHEN 'payslip_cancellations' THEN
      content := jsonb_build_object(
        'payslip_cancellations', (SELECT haben_pick(to_jsonb(c), cols -> 'payslip_cancellations') FROM payslip_cancellations c WHERE c.id = rid));
    WHEN 'quotes' THEN
      content := jsonb_build_object(
        'quotes', (SELECT haben_pick(to_jsonb(q), cols -> 'quotes') FROM quotes q WHERE q.id = rid),
        'quote_lines', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(l), cols -> 'quote_lines') ORDER BY l.id), '[]'::jsonb)
                          FROM quote_lines l WHERE l.quote_id = rid),
        'quote_attachments', (SELECT coalesce(jsonb_agg(haben_pick(to_jsonb(a), cols -> 'quote_attachments') ORDER BY a.id), '[]'::jsonb)
                                FROM quote_attachments a WHERE a.quote_id = rid));
    WHEN 'assets' THEN
      content := jsonb_build_object(
        'assets', (SELECT haben_pick(to_jsonb(a), cols -> 'assets') FROM assets a WHERE a.id = rid));
    ELSE
      RAISE EXCEPTION 'Für % gibt es kein Siegel', tbl;
  END CASE;
  RETURN encode(sha256(convert_to(content::text, 'UTF8')), 'hex');
END;
$$;
--> statement-breakpoint
-- Siegelformate für asset_depreciations (0480) und leased_vehicle_years (0488): neue Siegel rechnen das Jahr des Abgangs
-- bzw. Leasingendes über haben_wirtschaftsjahr; bestehende Siegel behalten Format 0 oder 1.
SELECT haben_migration_begin();
--> statement-breakpoint
DO $$ BEGIN EXECUTE haben_seal_builder_sql('haben_doc_asset_depreciations_2', jsonb_build_object(
  'art', 'asset_depreciations', 'tabelle', 'asset_depreciations', 'zusatz', jsonb_build_object('assets', $s$
    SELECT jsonb_build_object(
             'special_depreciation', CASE WHEN jsonb_typeof(a.special_depreciation) = 'array' THEN
               (SELECT coalesce(jsonb_agg(e ORDER BY e), '[]'::jsonb)
                  FROM jsonb_array_elements(a.special_depreciation) e
                 WHERE CASE WHEN coalesce(e ->> 'year', '') ~ '^[0-9]{1,4}$' THEN (e ->> 'year')::integer <= d.year ELSE true END)
               ELSE a.special_depreciation END,
             'disposal_date', CASE WHEN haben_wirtschaftsjahr(a.disposal_date) <= d.year THEN a.disposal_date END,
             'disposal_withdrawal', CASE WHEN haben_wirtschaftsjahr(a.disposal_date) <= d.year THEN a.disposal_withdrawal END,
             'linear_from_year', CASE WHEN a.linear_from_year <= d.year THEN a.linear_from_year END)
      FROM asset_depreciations d JOIN assets a ON a.id = d.asset_id WHERE d.id = $1$s$))); END $$;
--> statement-breakpoint
SELECT haben_seal_format('asset_depreciations', 'haben_doc_asset_depreciations_2', haben_seal_paths('asset_depreciations', '{}'));
--> statement-breakpoint
DO $$ BEGIN EXECUTE haben_seal_builder_sql('haben_doc_leased_vehicle_years_2', jsonb_build_object(
  'art', 'leased_vehicle_years', 'tabelle', 'leased_vehicle_years', 'zusatz', jsonb_build_object('leased_vehicles', $s$
    SELECT jsonb_build_object('list_price', v.list_price, 'drive', v.drive, 'rate', v.rate, 'vat', v.vat, 'lease_start', v.lease_start,
             'opening_date', v.opening_date, 'lease_end', CASE WHEN haben_wirtschaftsjahr(v.lease_end) <= y.year THEN v.lease_end END)
      FROM leased_vehicle_years y JOIN leased_vehicles v ON v.id = y.vehicle_id WHERE y.id = $1$s$))); END $$;
--> statement-breakpoint
SELECT haben_seal_format('leased_vehicle_years', 'haben_doc_leased_vehicle_years_2', haben_seal_paths('leased_vehicle_years', '{}'));
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
-- Beim Anlegen zählt der bisherige Monat 1: Buchungen ohne Firmendaten liegen schon im Kalenderjahr
CREATE FUNCTION haben_check_company_wirtschaftsjahr() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.wirtschaftsjahr_beginn = (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.wirtschaftsjahr_beginn END) THEN
    RETURN NEW;
  END IF;
  PERFORM haben_lock_audit_chain();
  IF EXISTS (SELECT 1 FROM journal_entries) OR EXISTS (SELECT 1 FROM year_closings) THEN
    RAISE EXCEPTION 'Es gibt schon Buchungen oder einen Jahresabschluss. Der Beginn des Wirtschaftsjahres lässt sich nur vor der ersten Buchung festlegen.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER company_wirtschaftsjahr_lock BEFORE INSERT OR UPDATE ON company
  FOR EACH ROW EXECUTE FUNCTION haben_check_company_wirtschaftsjahr();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);