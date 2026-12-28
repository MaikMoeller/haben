-- Nachträgliche Anschaffungskosten (#3938): nur anhängen, jede Zeile steht im Audit-Log. Anlage, Siegel und gebuchte AfA
-- bleiben unberührt; in ein Jahr mit gebuchter AfA kommt keine Zeile mehr, sonst passte sie nicht zum Plan. Die Sperre der
-- Anlage hält eine gleichzeitige Buchung der AfA auf.
CREATE FUNCTION haben_reject_booked_addition() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM assets WHERE id = NEW.asset_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM asset_depreciations WHERE asset_id = NEW.asset_id AND year >= haben_wirtschaftsjahr(NEW.date)) THEN
    RAISE EXCEPTION 'Anlage %: Für das Jahr der nachträglichen Anschaffungskosten ist die AfA schon gebucht', NEW.asset_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER asset_additions_booked BEFORE INSERT ON asset_additions
  FOR EACH ROW EXECUTE FUNCTION haben_reject_booked_addition();
--> statement-breakpoint
CREATE TRIGGER asset_additions_append_only BEFORE UPDATE OR DELETE ON asset_additions
  FOR EACH ROW EXECUTE FUNCTION haben_append_only();
--> statement-breakpoint
CREATE TRIGGER asset_additions_audit AFTER INSERT ON asset_additions
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER asset_additions_no_truncate BEFORE TRUNCATE ON asset_additions
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION haben_audited_append_only_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['abruf_laeufe',
    'accounting_transitions',
    'allocation_files',
    'allocation_notes',
    'amazon_settlement_reports',
    'annual_submission_figures',
    'annual_submissions',
    'app_versions',
    'archive_files',
    'asset_additions',
    'audit_hash_since',
    'bank_duplicate_check',
    'bank_duplicate_decisions',
    'bank_duplicate_reviews',
    'bank_import_transactions',
    'bank_imports',
    'bank_manual_entries',
    'bank_manual_entry_references',
    'bank_neutralizations',
    'bank_opening_balances',
    'bank_transactions',
    'cash_counts',
    'cash_entry_files',
    'contact_versions',
    'datev_bookings',
    'datev_exports',
    'datev_personenkonten',
    'delivery_note_cancellations',
    'delivery_notes',
    'dividends',
    'document_hospitality',
    'document_iban_decisions',
    'document_settlements',
    'dunnings',
    'ebay_deletion_notifications',
    'elster_messages',
    'external_import_settlements',
    'external_imports',
    'gbr_assignments',
    'import_batches',
    'import_conflicts',
    'import_movements',
    'import_resolutions',
    'import_sources',
    'inbox_messages',
    'integrity_explanations',
    'invoice_post_attachments',
    'invoice_settlements',
    'journal_umstellung',
    'kapest_submissions',
    'kleinunternehmer_changes',
    'legacy_bank_transactions',
    'legacy_dunning_files',
    'legacy_dunnings',
    'legacy_feed_entries',
    'legacy_file_states',
    'legacy_order_documents',
    'legacy_order_files',
    'legacy_order_pdf_attempts',
    'legacy_payment_states',
    'legacy_quote_decisions',
    'legacy_vat_report_files',
    'legacy_vat_reports',
    'legacy_voucher_payments',
    'lexoffice_voucher_files',
    'lexoffice_vouchers',
    'local_owner_recoveries',
    'lsta_submissions',
    'lstb_submissions',
    'mail_log',
    'order_confirmations',
    'password_changes',
    'postfach_documents',
    'postfach_erledigt',
    'postfach_requests',
    'reserved_ledger_accounts',
    'sepa_direct_debit_items',
    'sepa_direct_debits',
    'sepa_mandate_files',
    'sepa_mandate_revocations',
    'sepa_mandates',
    'sepa_payslip_items',
    'sepa_transfer_items',
    'sepa_transfers',
    'sevdesk_accounting_type_decisions',
    'sevdesk_accounting_types',
    'sevdesk_check_account_balances',
    'sevdesk_list_snapshots',
    'sevdesk_tax_sets',
    'shareholder_resolution_files',
    'shareholder_resolutions',
    'sso_issuers',
    'sso_takeovers',
    'store_payouts',
    'store_reports',
    'sv_portal_filings',
    'token_events',
    'user_logins',
    'ustid_bestaetigungen',
    'vat_extension_submissions',
    'vat_items_since',
    'vat_return_submissions',
    'write_offs',
    'year_closings',
    'zm_filings',
    'zm_submissions']
$$;