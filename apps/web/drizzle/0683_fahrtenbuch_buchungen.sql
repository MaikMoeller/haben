CREATE TABLE "trip_log_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"month" smallint NOT NULL,
	"business_km" integer NOT NULL,
	"total_km" integer NOT NULL,
	"running_with_vat" bigint NOT NULL,
	"running_without_vat" bigint NOT NULL,
	"leasing_with_vat" bigint NOT NULL,
	"leasing_without_vat" bigint NOT NULL,
	"depreciation" bigint NOT NULL,
	"acquisition" bigint NOT NULL,
	"cost_share" smallint NOT NULL,
	"withdrawal" bigint NOT NULL,
	"vat_base" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"note" text NOT NULL,
	"reverses_id" uuid,
	"entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_log_postings_month" CHECK ("trip_log_postings"."month" between 1 and 12 or "trip_log_postings"."month" between 41 and 45),
	CONSTRAINT "trip_log_postings_km" CHECK ("trip_log_postings"."total_km" > 0 and "trip_log_postings"."business_km" between 0 and "trip_log_postings"."total_km"),
	CONSTRAINT "trip_log_postings_costs" CHECK (least("trip_log_postings"."running_with_vat", "trip_log_postings"."running_without_vat", "trip_log_postings"."leasing_with_vat", "trip_log_postings"."leasing_without_vat", "trip_log_postings"."depreciation", "trip_log_postings"."acquisition") >= 0),
	CONSTRAINT "trip_log_postings_cost_share" CHECK ("trip_log_postings"."cost_share" in (10000, 5000, 2500)),
	CONSTRAINT "trip_log_postings_note" CHECK (btrim("trip_log_postings"."note") <> '')
);
--> statement-breakpoint
ALTER TABLE "trip_log_postings" ADD CONSTRAINT "trip_log_postings_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_log_postings" ADD CONSTRAINT "trip_log_postings_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_log_postings" ADD CONSTRAINT "trip_log_postings_reverses_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."trip_log_postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trip_log_postings_reverses" ON "trip_log_postings" USING btree ("reverses_id");--> statement-breakpoint
CREATE INDEX "trip_log_postings_vehicle" ON "trip_log_postings" USING btree ("vehicle_id","year");