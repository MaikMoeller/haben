DROP INDEX "annual_submissions_sent";--> statement-breakpoint
DROP INDEX "annual_submissions_vermerk";--> statement-breakpoint
ALTER TABLE "annual_submissions" ADD COLUMN "betrieb_id" uuid;--> statement-breakpoint
ALTER TABLE "betriebe" ADD COLUMN "steuernummer" text;--> statement-breakpoint
ALTER TABLE "betriebe" ADD COLUMN "bundesland" "bundesland";--> statement-breakpoint
ALTER TABLE "betriebe" ADD COLUMN "w_idnr" text;--> statement-breakpoint
ALTER TABLE "annual_submissions" ADD CONSTRAINT "annual_submissions_betrieb_id_betriebe_id_fk" FOREIGN KEY ("betrieb_id") REFERENCES "public"."betriebe"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Je Erklärung, Jahr und Betrieb eine Erstabgabe bzw. ein Vermerk (#484). NULLS NOT DISTINCT lässt die Abgaben ohne Betrieb (null) wie bisher
-- je Jahr nur einmal zu; von Hand ergänzt, weil drizzle es an Indexen nicht kennt. Bestehende Zeilen behalten betrieb_id = null.
CREATE UNIQUE INDEX "annual_submissions_sent" ON "annual_submissions" USING btree ("form","year","betrieb_id") NULLS NOT DISTINCT WHERE "annual_submissions"."kind" = 'send' and "annual_submissions"."ok" and "annual_submissions"."corrects_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "annual_submissions_vermerk" ON "annual_submissions" USING btree ("form","year","betrieb_id") NULLS NOT DISTINCT WHERE "annual_submissions"."kind" = 'vermerk';--> statement-breakpoint
ALTER TABLE "betriebe" ADD CONSTRAINT "betriebe_steuernummer" CHECK (("betriebe"."steuernummer" is null) = ("betriebe"."bundesland" is null) and length(btrim(coalesce("betriebe"."steuernummer", 'x'))) between 1 and 20);--> statement-breakpoint
ALTER TABLE "betriebe" ADD CONSTRAINT "betriebe_w_idnr" CHECK ("betriebe"."w_idnr" is null or ("betriebe"."w_idnr" ~ '^DE[0-9]{9}-[0-9]{5}$' and "betriebe"."w_idnr" !~ '-00000$'));