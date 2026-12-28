ALTER TABLE "recurring_documents" ADD COLUMN "min_term_end" date;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD COLUMN "renewal_months" smallint;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD COLUMN "notice_period" text;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD COLUMN "notice_done_for" date;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "min_term_end" date;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "renewal_months" smallint;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "notice_period" text;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "notice_done_for" date;--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD CONSTRAINT "recurring_documents_notice_period" CHECK ("recurring_documents"."notice_period" ~ '^P[1-9][0-9]?[WM]$');--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD CONSTRAINT "recurring_documents_renewal_months" CHECK ("recurring_documents"."renewal_months" between 1 and 120);--> statement-breakpoint
ALTER TABLE "recurring_documents" ADD CONSTRAINT "recurring_documents_contract_term" CHECK (("recurring_documents"."min_term_end" is null) = ("recurring_documents"."notice_period" is null) and ("recurring_documents"."min_term_end" is not null or ("recurring_documents"."renewal_months" is null and "recurring_documents"."notice_done_for" is null)));--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_notice_period" CHECK ("recurring_invoices"."notice_period" ~ '^P[1-9][0-9]?[WM]$');--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_renewal_months" CHECK ("recurring_invoices"."renewal_months" between 1 and 120);--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_contract_term" CHECK (("recurring_invoices"."min_term_end" is null) = ("recurring_invoices"."notice_period" is null) and ("recurring_invoices"."min_term_end" is not null or ("recurring_invoices"."renewal_months" is null and "recurring_invoices"."notice_done_for" is null)));