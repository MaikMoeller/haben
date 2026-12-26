CREATE TABLE "bank_pending_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"booking_date" date,
	"amount" bigint NOT NULL,
	"pending_counterparty_name" text DEFAULT '' NOT NULL,
	"pending_counterparty_iban" text,
	"pending_purpose" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bank_pending_transactions" ADD CONSTRAINT "bank_pending_transactions_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_pending_transactions_account" ON "bank_pending_transactions" USING btree ("bank_account_id");