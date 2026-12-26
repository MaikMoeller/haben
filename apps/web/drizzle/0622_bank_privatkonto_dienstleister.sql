ALTER TABLE "bank_accounts" DROP CONSTRAINT "bank_accounts_provider";--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_provider" CHECK (("bank_accounts"."purpose" = 'zahlungsdienstleister' and "bank_accounts"."provider" is not null and "bank_accounts"."iban" is null and not "bank_accounts"."card_clearing_account"
        and (("bank_accounts"."ledger_index" between 1 and 9 and "bank_accounts"."bank_ledger_index" is null) or ("bank_accounts"."ledger_index" is null and "bank_accounts"."bank_ledger_index" is not null)))
      or ("bank_accounts"."purpose" = 'kreditkarte' and "bank_accounts"."provider" is null and "bank_accounts"."bank_ledger_index" is null
        and (("bank_accounts"."card_clearing_account" and "bank_accounts"."ledger_index" is null) or (not "bank_accounts"."card_clearing_account" and "bank_accounts"."ledger_index" is not null and "bank_accounts"."ledger_index" between 1 and 9)))
      or ("bank_accounts"."purpose" = 'privat' and "bank_accounts"."provider" is not null and "bank_accounts"."iban" is null and "bank_accounts"."ledger_index" is null and "bank_accounts"."bank_ledger_index" is null
        and not "bank_accounts"."card_clearing_account")
      or ("bank_accounts"."purpose" not in ('zahlungsdienstleister', 'kreditkarte') and "bank_accounts"."provider" is null and "bank_accounts"."ledger_index" is null and "bank_accounts"."iban" is not null
        and not "bank_accounts"."card_clearing_account"));