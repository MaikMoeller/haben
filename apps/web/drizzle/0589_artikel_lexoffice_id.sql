ALTER TABLE "articles" ADD COLUMN "lexoffice_id" text;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_lexoffice_id_unique" UNIQUE("lexoffice_id");