ALTER TABLE "contacts" DROP CONSTRAINT "contacts_debitor_nr_unique";--> statement-breakpoint
ALTER TABLE "contacts" DROP CONSTRAINT "contacts_kreditor_nr_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_debitor_nr_unique" ON "contacts" USING btree ("debitor_nr") WHERE "contacts"."debitor_nr" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_kreditor_nr_unique" ON "contacts" USING btree ("kreditor_nr") WHERE "contacts"."kreditor_nr" is not null;