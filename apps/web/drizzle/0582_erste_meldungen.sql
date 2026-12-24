ALTER TABLE "company" ADD COLUMN "erste_voranmeldung" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "erste_jahreserklaerung" smallint;--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_erste_voranmeldung" CHECK ("company"."erste_voranmeldung" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$');--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_erste_jahreserklaerung" CHECK ("company"."erste_jahreserklaerung" between 2000 and 2099);