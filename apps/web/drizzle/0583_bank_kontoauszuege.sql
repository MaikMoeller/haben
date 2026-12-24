CREATE TABLE "bank_statement_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_cancellations_statement_id_unique" UNIQUE("statement_id")
);
--> statement-breakpoint
CREATE TABLE "bank_statement_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	CONSTRAINT "bank_statement_transactions_once" UNIQUE("statement_id","transaction_id")
);
--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"number" text DEFAULT '' NOT NULL,
	"opening_balance" bigint,
	"closing_balance" bigint,
	"locked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statements_period" CHECK ("bank_statements"."period_from" <= "bank_statements"."period_to"),
	CONSTRAINT "bank_statements_number" CHECK (length("bank_statements"."number") <= 100)
);
--> statement-breakpoint
ALTER TABLE "bank_statement_cancellations" ADD CONSTRAINT "bank_statement_cancellations_statement_id_bank_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."bank_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_transactions" ADD CONSTRAINT "bank_statement_transactions_statement_id_bank_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."bank_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_transactions" ADD CONSTRAINT "bank_statement_transactions_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_statement_transactions_transaction" ON "bank_statement_transactions" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "bank_statements_account_period" ON "bank_statements" USING btree ("bank_account_id","period_from");--> statement-breakpoint
CREATE INDEX "bank_statements_sha256" ON "bank_statements" USING btree ("sha256");