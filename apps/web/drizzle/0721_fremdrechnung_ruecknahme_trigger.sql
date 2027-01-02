-- Zurückgenommene Übernahme aus einem Fremdsystem (#3969): nur anhängbar und versiegelt. Die Rechnung selbst bleibt gesperrt
-- (invoices_locked) und versiegelt.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
CREATE FUNCTION haben_check_invoice_withdrawal() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM invoices i
                  WHERE i.id = NEW.invoice_id AND i.locked_at IS NOT NULL AND i.kind = 'rechnung' AND i.external_source = 'fremdsystem') THEN
    RAISE EXCEPTION 'Rechnung % ist keine übernommene Rechnung aus einem Fremdsystem', NEW.invoice_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM invoices k WHERE k.corrects_id = NEW.invoice_id) THEN
    RAISE EXCEPTION 'Zu Rechnung % gibt es ein Storno oder eine Korrektur', NEW.invoice_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER invoice_withdrawals_check BEFORE INSERT ON invoice_withdrawals
  FOR EACH ROW EXECUTE FUNCTION haben_check_invoice_withdrawal();
--> statement-breakpoint
CREATE TRIGGER invoice_withdrawals_append_only BEFORE UPDATE OR DELETE ON invoice_withdrawals
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER invoice_withdrawals_audit AFTER INSERT ON invoice_withdrawals
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER invoice_withdrawals_no_truncate BEFORE TRUNCATE ON invoice_withdrawals
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
-- Der Index invoices_number_unique lässt eine Nummer ein zweites Mal nur mit dem nächsten Zähler zu. Den gibt es hier allein
-- nach einer Rücknahme; nach einem Storno bleibt die Nummer vergeben.
CREATE FUNCTION haben_check_reused_invoice_number() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM invoices i JOIN invoice_withdrawals w ON w.invoice_id = i.id
                  WHERE i.external_source = 'fremdsystem' AND i.number = NEW.number AND i.external_sequence = NEW.external_sequence - 1) THEN
    RAISE EXCEPTION 'Rechnungsnummer % ist vergeben', NEW.number USING ERRCODE = 'unique_violation', CONSTRAINT = 'invoices_number_unique';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER invoices_reused_number BEFORE UPDATE OF number, external_source, external_sequence ON invoices
  FOR EACH ROW WHEN (NEW.external_source = 'fremdsystem' AND NEW.external_sequence <> 0 AND NEW.number IS NOT NULL AND OLD.locked_at IS NULL)
  EXECUTE FUNCTION haben_check_reused_invoice_number();
--> statement-breakpoint
CREATE TRIGGER invoices_reused_number_insert BEFORE INSERT ON invoices
  FOR EACH ROW WHEN (NEW.external_source = 'fremdsystem' AND NEW.external_sequence <> 0 AND NEW.number IS NOT NULL)
  EXECUTE FUNCTION haben_check_reused_invoice_number();
--> statement-breakpoint
-- Neue Art im Siegel (docs/entwicklung-migrationen.md, „Versiegelte Tabellen ändern“)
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
  UNION ALL SELECT t.id, true FROM trip_log_postings t WHERE $1 = 'trip_log_postings'
  UNION ALL SELECT t.id, true FROM invoice_withdrawals t WHERE $1 = 'invoice_withdrawals';
END;
--> statement-breakpoint
CREATE TRIGGER invoice_withdrawals_seal AFTER INSERT ON invoice_withdrawals
  FOR EACH ROW EXECUTE FUNCTION haben_seal('invoice_withdrawals');
--> statement-breakpoint
DO $$
DECLARE
  ruecknahmen jsonb := jsonb_build_object('art', 'invoice_withdrawals', 'tabelle', 'invoice_withdrawals');
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_invoice_withdrawals_1', ruecknahmen);
  PERFORM haben_seal_format('invoice_withdrawals', 'haben_doc_invoice_withdrawals_1', haben_seal_paths('invoice_withdrawals', ruecknahmen));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
--> statement-breakpoint
-- Aus 0562: Eine zurückgenommene Übernahme hält den Stand nicht mehr fest, wie Rechnung und Storno (#3969).
CREATE OR REPLACE FUNCTION haben_regelbesteuerung_festgehalten(von date, bis date, nur_steuerlich boolean DEFAULT false)
RETURNS TABLE (datum date, art text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH rechnungen AS (
    SELECT id, kind, corrects_id, net, tax, gross,
           least(issue_date, coalesce(service_from, service_date, issue_date)) AS anfang,
           greatest(issue_date, coalesce(service_to, service_date, issue_date)) AS ende
      FROM invoices i WHERE status = 'final'
        AND NOT EXISTS (SELECT FROM invoice_withdrawals w WHERE w.invoice_id = i.id)
  ), rechnungspaare AS (
    SELECT r.id AS original, s.id AS storno
      FROM rechnungen r JOIN rechnungen s ON s.corrects_id = r.id
      WHERE r.kind <> 'storno' AND s.kind = 'storno'
        AND r.anfang >= von AND s.anfang >= von
        AND (bis IS NULL OR (r.ende <= bis AND s.ende <= bis))
        AND (s.net, s.tax, s.gross) = (-r.net, -r.tax, -r.gross)
  ), stornierte_rechnungen AS (
    SELECT original AS id FROM rechnungspaare UNION ALL SELECT storno FROM rechnungspaare
  ), buchungspaare AS (
    -- Eine Gegenbuchung verweist direkt auf das Original. Ein Storno der Gegenbuchung
    -- oder mehrere Verweise auf dasselbe Original ergeben kein eindeutiges Paar.
    SELECT ARRAY[b.id, g.id] AS ids
      FROM journal_entries b JOIN journal_entries g ON g.reverses_id = b.id
      WHERE b.reverses_id IS NULL AND b.date >= von AND g.date >= von
        AND (bis IS NULL OR (b.date <= bis AND g.date <= bis))
        AND b.locked_at IS NOT NULL AND g.locked_at IS NOT NULL
        AND NOT EXISTS (SELECT FROM journal_entries z WHERE z.reverses_id = b.id AND z.id <> g.id)
        AND NOT EXISTS (SELECT FROM journal_entries z WHERE z.reverses_id = g.id)
    UNION ALL
    -- Rechnung und Storno buchen jeweils unter ihrer eigenen ID, ohne reverses_id.
    SELECT array_agg(b.id)
      FROM rechnungspaare p JOIN journal_entries b ON b.source_type = 'invoice' AND b.source_id IN (p.original, p.storno)
      GROUP BY p.original
      HAVING min(b.date) >= von AND (bis IS NULL OR max(b.date) <= bis) AND bool_and(b.locked_at IS NOT NULL)
  ), ausgeglichen AS (
    -- Ein Verweis allein beweist an der App vorbei noch keine Gegenbuchung.
    SELECT unnest(p.ids) AS id FROM buchungspaare p
      WHERE NOT EXISTS (
        SELECT FROM journal_entries b JOIN journal_lines l ON l.entry_id = b.id
          WHERE b.id = ANY(p.ids)
          GROUP BY b.kontenrahmen, l.account, l.tax_code
          HAVING sum(l.debit) <> sum(l.credit) OR sum(l.basis) <> 0
      )
  )
  SELECT tag, grund FROM (
    SELECT max(b.date) AS tag,
        CASE WHEN nur_steuerlich THEN 'eine Buchung mit Steuer oder auf einem Erlöskonto' ELSE 'eine Buchung' END AS grund
      FROM journal_entries b
      WHERE (von IS NULL OR b.date >= von) AND (bis IS NULL OR b.date <= bis)
        AND (NOT nur_steuerlich OR EXISTS (
          SELECT FROM journal_lines l WHERE l.entry_id = b.id AND haben_buchungszeile_steuerlich(b.kontenrahmen, l.account, l.tax_code)))
        AND NOT EXISTS (SELECT FROM ausgeglichen a WHERE a.id = b.id)
    UNION ALL
    SELECT max(r.ende),
        CASE WHEN nur_steuerlich THEN 'eine festgeschriebene Rechnung mit Umsatzsteuer' ELSE 'eine festgeschriebene Rechnung' END
      FROM rechnungen r
      WHERE (von IS NULL OR r.ende >= von) AND (bis IS NULL OR r.anfang <= bis)
        -- Auch je Satz ausgewiesene Steuer, die sich in der Summe zu 0 aufhebt
        AND (NOT nur_steuerlich OR r.tax <> 0
          OR EXISTS (SELECT FROM invoice_lines l WHERE l.invoice_id = r.id AND l.tax_rate <> 0 AND l.net <> 0))
        AND NOT EXISTS (SELECT FROM stornierte_rechnungen s WHERE s.id = r.id)
    UNION ALL
    SELECT max(ende), 'eine gesendete Voranmeldung' FROM (
      SELECT make_date(year, CASE WHEN month > 40 THEN (month - 40) * 3 - 2 ELSE month END, 1) AS anfang,
             (make_date(year, CASE WHEN month > 40 THEN (month - 40) * 3 ELSE month END, 1)
               + interval '1 month' - interval '1 day')::date AS ende
        FROM vat_returns WHERE status = 'sent'
    ) v WHERE (von IS NULL OR ende >= von) AND (bis IS NULL OR anfang <= bis)
    UNION ALL
    -- Den Vorsteuerabzug entscheidet der Stand beim Bezug der Leistung (Abschn. 15.1 Abs. 5 UStAE), nicht der Buchungstag:
    -- Ein Beleg mit Vorsteuer über eine Leistung in dieser Zeit sähe als Kleinunternehmer auch dann anders aus, wenn er
    -- erst danach gebucht ist. Ein stornierter Beleg zählt nicht.
    SELECT max(coalesce(d.service_to, d.service_from, d.document_date)), 'ein gebuchter Beleg mit Vorsteuer'
      FROM documents d
      WHERE nur_steuerlich AND d.status = 'gebucht' AND d.vorsteuer_abzug
        AND (von IS NULL OR coalesce(d.service_to, d.service_from, d.document_date) >= von)
        AND (bis IS NULL OR coalesce(d.service_to, d.service_from, d.document_date) <= bis)
        AND EXISTS (
          SELECT FROM journal_entries b JOIN journal_lines l ON l.entry_id = b.id
            WHERE b.source_type = 'document' AND b.source_id = d.id
              AND haben_buchungszeile_steuerlich(b.kontenrahmen, l.account, l.tax_code))
        AND NOT EXISTS (SELECT FROM document_cancellations c WHERE c.document_id = d.id)
  ) x WHERE tag IS NOT NULL ORDER BY tag DESC LIMIT 1
$$;
