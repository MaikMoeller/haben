CREATE TABLE "leased_vehicle_years" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"private_use" bigint NOT NULL,
	"private_use_vat" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leased_vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"list_price" bigint NOT NULL,
	"drive" text NOT NULL,
	"rate" smallint NOT NULL,
	"vat" boolean NOT NULL,
	"lease_start" date NOT NULL,
	"opening_date" date,
	"lease_end" date,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leased_vehicles_list_price_positive" CHECK ("leased_vehicles"."list_price" > 0),
	CONSTRAINT "leased_vehicles_rate" CHECK ("leased_vehicles"."rate" in (100, 50, 25)),
	CONSTRAINT "leased_vehicles_lease_end" CHECK ("leased_vehicles"."lease_end" is null or "leased_vehicles"."lease_end" >= "leased_vehicles"."lease_start"),
	CONSTRAINT "leased_vehicles_opening_date" CHECK ("leased_vehicles"."opening_date" is null or ("leased_vehicles"."opening_date" > "leased_vehicles"."lease_start" and extract(day from "leased_vehicles"."opening_date") = 1 and ("leased_vehicles"."lease_end" is null or "leased_vehicles"."lease_end" >= "leased_vehicles"."opening_date")))
);
--> statement-breakpoint
ALTER TABLE "leased_vehicle_years" ADD CONSTRAINT "leased_vehicle_years_vehicle_id_leased_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."leased_vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leased_vehicle_years" ADD CONSTRAINT "leased_vehicle_years_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leased_vehicle_years_year" ON "leased_vehicle_years" USING btree ("vehicle_id","year");