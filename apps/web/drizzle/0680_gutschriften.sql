CREATE TABLE "self_billings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"number_year" smallint NOT NULL,
	"number_counter" integer NOT NULL,
	"document_id" uuid NOT NULL,
	"document" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "self_billings_number_unique" UNIQUE("number"),
	CONSTRAINT "self_billings_document_id_unique" UNIQUE("document_id"),
	CONSTRAINT "self_billings_number_counter_positive" CHECK ("self_billings"."number_counter" > 0)
);
--> statement-breakpoint
ALTER TABLE "self_billings" ADD CONSTRAINT "self_billings_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "self_billings_number_counter" ON "self_billings" USING btree ("number_year","number_counter");