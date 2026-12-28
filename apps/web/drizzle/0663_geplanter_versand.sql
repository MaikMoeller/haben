CREATE TABLE "scheduled_mails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid,
	"quote_id" uuid,
	"send_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"note" text,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"copy_to_me" boolean NOT NULL,
	"contact_person_copy" boolean NOT NULL,
	"attachment_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_mails_document" CHECK (num_nonnulls("scheduled_mails"."invoice_id", "scheduled_mails"."quote_id") = 1),
	CONSTRAINT "scheduled_mails_status" CHECK ("scheduled_mails"."status" in ('planned', 'sending', 'sent', 'dropped', 'cancelled', 'failed', 'unresolved')),
	CONSTRAINT "scheduled_mails_note" CHECK (("scheduled_mails"."status" in ('dropped', 'failed', 'unresolved')) = ("scheduled_mails"."note" is not null))
);
--> statement-breakpoint
ALTER TABLE "scheduled_mails" ADD CONSTRAINT "scheduled_mails_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_mails" ADD CONSTRAINT "scheduled_mails_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_mails_open_invoice" ON "scheduled_mails" USING btree ("invoice_id") WHERE "scheduled_mails"."status" in ('planned', 'sending', 'failed', 'unresolved');--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_mails_open_quote" ON "scheduled_mails" USING btree ("quote_id") WHERE "scheduled_mails"."status" in ('planned', 'sending', 'failed', 'unresolved');