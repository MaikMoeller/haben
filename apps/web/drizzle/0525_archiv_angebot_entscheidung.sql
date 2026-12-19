CREATE TABLE "legacy_quote_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_quote_decisions_decision" CHECK ("legacy_quote_decisions"."decision" in ('accepted', 'declined'))
);
--> statement-breakpoint
ALTER TABLE "legacy_quote_decisions" ADD CONSTRAINT "legacy_quote_decisions_id_legacy_order_documents_id_fk" FOREIGN KEY ("id") REFERENCES "public"."legacy_order_documents"("id") ON DELETE no action ON UPDATE no action;