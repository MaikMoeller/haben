CREATE TABLE "accounting_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"year" smallint NOT NULL,
	"kind" text NOT NULL,
	"opening_entry_id" uuid,
	"balances" jsonb NOT NULL,
	"corrections" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_transitions_year" CHECK ("accounting_transitions"."year" between 2000 and 2100),
	CONSTRAINT "accounting_transitions_kind" CHECK ("accounting_transitions"."kind" in ('wechsel','direkt')),
	CONSTRAINT "accounting_transitions_arrays" CHECK (jsonb_typeof("accounting_transitions"."balances") = 'array' and jsonb_typeof("accounting_transitions"."corrections") = 'array'),
	CONSTRAINT "accounting_transitions_direct" CHECK ("accounting_transitions"."kind" <> 'direkt' or "accounting_transitions"."corrections" = '[]'::jsonb)
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "bilanz_ab_jahr" smallint;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "bilanz_einstieg" text;--> statement-breakpoint
ALTER TABLE "accounting_transitions" ADD CONSTRAINT "accounting_transitions_opening_entry_id_journal_entries_id_fk" FOREIGN KEY ("opening_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_transitions_einmal" ON "accounting_transitions" USING btree ((true));--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_bilanz_ab_jahr" CHECK (("company"."bilanz_ab_jahr" is null and "company"."bilanz_einstieg" is null) or ("company"."rechtsform" in ('einzelunternehmen', 'ek') and "company"."bilanz_ab_jahr" is not null and "company"."bilanz_ab_jahr" between 2000 and 2100 and "company"."bilanz_einstieg" is not null and "company"."bilanz_einstieg" in ('wechsel', 'direkt')));