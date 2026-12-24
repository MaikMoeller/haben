-- easybank-Kreditkartenumsätze (#3864) stammen aus einer Datei wie die übrigen Dateiformate: Zwei Zeilen derselben Datei
-- dürfen von Hand als Dublette markiert werden. Die Funktion aus 0447 bleibt sonst unverändert.
CREATE OR REPLACE FUNCTION haben_bank_duplicate_import_blocked(left_id uuid, right_id uuid, manual boolean) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN manual IS NOT TRUE THEN haben_bank_shared_fetch(left_id, right_id)
    ELSE EXISTS (
      SELECT 1
      FROM (
        SELECT import_id, true AS ursprung FROM bank_transactions WHERE id = left_id
        UNION ALL SELECT bank_import_id, false FROM bank_import_transactions WHERE transaction_id = left_id
      ) links
      JOIN (
        SELECT import_id, true AS ursprung FROM bank_transactions WHERE id = right_id
        UNION ALL SELECT bank_import_id, false FROM bank_import_transactions WHERE transaction_id = right_id
      ) rechts USING (import_id)
      JOIN bank_imports i ON i.id = links.import_id
      WHERE NOT (links.ursprung AND rechts.ursprung AND (
        i.format IN ('dkb-csv', 'dkb-csv-alt', 'n26-csv', 'swan-csv', 'commerzbank-csv', 'bw-bank-csv',
          'ing-csv', 'c24-csv', 'consorsbank-csv', 'volksbank-csv', 'easybank-xlsx', 'deutsche-bank-group-csv', 'csv-zuordnung', 'camt053', 'accountable-xlsx',
          'paypal-csv', 'stripe-csv', 'shopify-payments-csv', 'ebay-csv', 'etsy-csv')
        OR (i.format = 'amazon-settlement' AND coalesce((
          SELECT bool_and(a.quelle = 'datei') FROM amazon_settlement_reports a WHERE a.bank_import_id = i.id
        ), false))
      ))
    )
  END;
$$;
