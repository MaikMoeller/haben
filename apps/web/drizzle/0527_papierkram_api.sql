CREATE TABLE "papierkram_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"domain" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "papierkram_connection_single_row" CHECK ("papierkram_connection"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "papierkram_id" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_papierkram_id_unique" UNIQUE("papierkram_id");