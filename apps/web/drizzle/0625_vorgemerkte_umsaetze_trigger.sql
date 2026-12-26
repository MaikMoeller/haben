-- Vorgemerkte Umsätze (#1394): Der Abruf legt sie an und löscht sie, beides steht im Audit-Log. Kein TRUNCATE, das liefe
-- am Audit-Log vorbei. Die Tabelle liegt außerhalb jedes Siegels.
-- Gegenseite, IBAN und Zweck lässt das Protokoll weg: Vieles bucht die Bank nie, dafür gibt es keine Aufbewahrungspflicht, und
-- aus dem Protokoll lässt sich nichts löschen. Die Liste wirkt über den Spaltennamen, deshalb heißen sie nur hier so.
CREATE OR REPLACE FUNCTION haben_audit_omitted_columns() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['ciphertext', 'pin_ciphertext', 'protocol_pdf', 'pdf', 'xml', 'logo', 'background', 'request_xml',
               'response_xml', 'server_response_xml', 'abholung', 'backup_codes_ciphertext', 'font',
               'pending_counterparty_name', 'pending_counterparty_iban', 'pending_purpose']
$$;
--> statement-breakpoint
CREATE TRIGGER bank_pending_transactions_audit AFTER INSERT OR UPDATE OR DELETE ON bank_pending_transactions
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE TRIGGER bank_pending_transactions_no_truncate BEFORE TRUNCATE ON bank_pending_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
