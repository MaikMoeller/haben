-- Siegelbefunde an den bestehenden Buchungen vor und nach den Triggeränderungen erhalten (#3096).
SELECT haben_migration_begin();
--> statement-breakpoint
-- Geprüfte Eröffnungen sind unveränderliche Ereignisse; der vorhandene Audit-Trigger führt Akteur und Hash-Kette.
CREATE TRIGGER accounting_transitions_append_only BEFORE UPDATE OR DELETE ON accounting_transitions
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER accounting_transitions_audit AFTER INSERT ON accounting_transitions
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER accounting_transitions_no_truncate BEFORE TRUNCATE ON accounting_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_audited_append_only_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['accounting_transitions',
    'amazon_settlement_reports', 'annual_submission_figures', 'annual_submissions', 'app_versions', 'archive_files', 'audit_hash_since',
    'bank_duplicate_check', 'bank_duplicate_decisions', 'bank_duplicate_reviews', 'bank_import_transactions', 'bank_imports', 'bank_manual_entries',
    'bank_manual_entry_references', 'bank_neutralizations', 'bank_opening_balances', 'bank_transactions', 'contact_versions',
    'datev_bookings', 'datev_personenkonten', 'delivery_note_cancellations', 'delivery_notes', 'dividends', 'document_iban_decisions',
    'document_settlements', 'dunnings', 'ebay_deletion_notifications', 'elster_messages', 'external_import_settlements', 'external_imports',
    'gbr_assignments', 'import_batches', 'import_conflicts', 'import_movements', 'import_resolutions', 'import_sources', 'inbox_messages',
    'invoice_settlements', 'journal_umstellung', 'kapest_submissions', 'legacy_bank_transactions', 'legacy_dunning_files', 'legacy_dunnings',
    'legacy_feed_entries', 'legacy_file_states', 'legacy_order_documents', 'legacy_order_files', 'legacy_order_pdf_attempts',
    'legacy_vat_report_files', 'legacy_vat_reports', 'legacy_voucher_payments', 'lexoffice_voucher_files', 'lexoffice_vouchers',
    'local_owner_recoveries', 'lsta_submissions', 'lstb_submissions', 'mail_log', 'order_confirmations', 'password_changes',
    'postfach_documents', 'postfach_erledigt', 'postfach_requests', 'reserved_ledger_accounts', 'sepa_direct_debit_items', 'sepa_direct_debits',
    'sepa_mandate_files', 'sepa_mandate_revocations', 'sepa_mandates', 'sepa_transfer_items', 'sepa_transfers',
    'sevdesk_accounting_type_decisions', 'sevdesk_accounting_types', 'sevdesk_check_account_balances', 'sevdesk_list_snapshots',
    'sevdesk_tax_sets', 'shareholder_resolution_files', 'shareholder_resolutions', 'sso_issuers', 'sso_takeovers', 'store_payouts',
    'store_reports', 'sv_portal_filings', 'token_events', 'user_logins', 'ustid_bestaetigungen', 'vat_extension_submissions',
    'vat_items_since', 'vat_return_submissions', 'write_offs', 'year_closings', 'zm_filings', 'zm_submissions']
$$;

--> statement-breakpoint
-- Ein isoliertes Storno nähme der weitergeltenden Gewinnermittlung ihre geprüften Anfangsbestände.
CREATE FUNCTION haben_check_transition_reversal() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM haben_lock_audit_chain();
  IF EXISTS (SELECT 1 FROM accounting_transitions WHERE opening_entry_id = NEW.reverses_id) THEN
    RAISE EXCEPTION 'Die Eröffnung ist Teil der festgeschriebenen Gewinnermittlung und lässt sich nicht einzeln stornieren.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_transition_reversal BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION haben_check_transition_reversal();

--> statement-breakpoint
CREATE FUNCTION haben_check_transition_company() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE beginn accounting_transitions;
BEGIN
  PERFORM haben_lock_audit_chain();
  SELECT * INTO beginn FROM accounting_transitions LIMIT 1;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Die Gewinnermittlung ist festgeschrieben; die zugehörigen Firmendaten dürfen nicht gelöscht werden.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bilanz_ab_jahr IS DISTINCT FROM beginn.year OR NEW.bilanz_einstieg IS DISTINCT FROM beginn.kind THEN
    RAISE EXCEPTION 'Die Gewinnermittlung ist festgeschrieben; Jahr und Ausgangslage dürfen nicht geändert werden.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kontenrahmen IS DISTINCT FROM OLD.kontenrahmen THEN
    RAISE EXCEPTION 'Der Kontenrahmen der geprüften Eröffnungsbilanz ist festgeschrieben.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER company_transition_fixed BEFORE UPDATE OR DELETE ON company
  FOR EACH ROW EXECUTE FUNCTION haben_check_transition_company();
--> statement-breakpoint
-- Das Ereignis darf nicht ohne zugehörigen Methodenbeginn und geprüfte, festgeschriebene Eröffnung stehen bleiben.
CREATE OR REPLACE FUNCTION haben_require_transition_complete() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM haben_lock_audit_chain();
  IF NOT EXISTS (SELECT 1 FROM company WHERE id=1 AND rechtsform IN ('einzelunternehmen','ek')
    AND bilanz_ab_jahr=NEW.year AND bilanz_einstieg=NEW.kind) THEN
    RAISE EXCEPTION 'Der geprüfte Bilanzstart muss zusammen mit der Gewinnermittlung festgeschrieben werden.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind='wechsel' AND NOT EXISTS (SELECT 1 FROM year_closings WHERE year=NEW.year-1) THEN
    RAISE EXCEPTION 'Das letzte EÜR-Jahr ist noch offen.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.opening_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM journal_entries WHERE id=NEW.opening_entry_id AND source_type='eroeffnung'
      AND source_id=NEW.id AND date=make_date(NEW.year,1,1) AND locked_at IS NOT NULL AND reverses_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Der Bilanzstart braucht seine festgeschriebene Eröffnung.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.opening_entry_id IS NULL AND NEW.balances <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Eröffnungsbestände brauchen eine festgeschriebene Buchung.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER accounting_transitions_complete AFTER INSERT ON accounting_transitions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION haben_require_transition_complete();

--> statement-breakpoint
-- Auch umgekehrt: Eine Einstellung ohne geprüftes Ereignis darf beim Commit nicht übrig bleiben.
CREATE FUNCTION haben_require_company_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM haben_lock_audit_chain();
  IF EXISTS (SELECT 1 FROM company c WHERE c.id=1 AND c.bilanz_ab_jahr IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM accounting_transitions a WHERE a.year=c.bilanz_ab_jahr AND a.kind=c.bilanz_einstieg
  )) THEN
    RAISE EXCEPTION 'Der Bilanzbeginn braucht eine gemeinsam festgeschriebene geprüfte Eröffnung.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER company_transition_complete AFTER INSERT OR UPDATE ON company
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION haben_require_company_transition();

--> statement-breakpoint
-- Wie gewinnermittlungImJahr: Die neue Anforderung folgt dem Rechnungsjahr, Altbelege behalten ihren Marker.
-- Die bestehende Kettensperre serialisiert weiter mit dem Rechtsformwechsel (0224 bleibt unverändert).
CREATE OR REPLACE FUNCTION haben_check_advance_rechtsform() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM haben_lock_audit_chain();
  IF NOT EXISTS (
    SELECT 1 FROM company WHERE id = 1 AND (
      rechtsform IN ('gmbh', 'ug') OR (
        rechtsform IN ('einzelunternehmen', 'ek') AND bilanz_ab_jahr IS NOT NULL
        AND (bilanz_einstieg = 'direkt' OR EXTRACT(YEAR FROM NEW.issue_date) >= bilanz_ab_jahr)
      )
    )
  ) THEN
    RAISE EXCEPTION 'Die Rechtsform wurde während der Festschreibung geändert. Bitte die Anzahlungsanforderung erneut prüfen.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
