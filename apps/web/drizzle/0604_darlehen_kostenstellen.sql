ALTER TABLE "loans" ADD COLUMN "default_kost1_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "default_kost2_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_default_kost1_id_cost_centers_id_fk" FOREIGN KEY ("default_kost1_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_default_kost2_id_cost_centers_id_fk" FOREIGN KEY ("default_kost2_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;