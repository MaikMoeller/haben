CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"start_km" integer NOT NULL,
	"end_km" integer NOT NULL,
	"destination" text DEFAULT '' NOT NULL,
	"detour" text DEFAULT '' NOT NULL,
	"purpose" text DEFAULT '' NOT NULL,
	"partner" text DEFAULT '' NOT NULL,
	"reverses_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trips_km" CHECK ("trips"."start_km" >= 0 and case when "trips"."kind" = 'stand' then "trips"."end_km" = "trips"."start_km" else "trips"."end_km" > "trips"."start_km" end),
	CONSTRAINT "trips_dates" CHECK ("trips"."end_date" >= "trips"."start_date" and ("trips"."kind" <> 'stand' or "trips"."end_date" = "trips"."start_date")),
	CONSTRAINT "trips_business" CHECK ("trips"."kind" <> 'betrieblich' or (btrim("trips"."destination") <> '' and btrim("trips"."purpose") <> '')),
	CONSTRAINT "trips_only_business" CHECK ("trips"."kind" = 'betrieblich' or ("trips"."detour" = '' and "trips"."purpose" = '' and "trips"."partner" = '')),
	CONSTRAINT "trips_private" CHECK ("trips"."kind" not in ('privat', 'stand') or "trips"."destination" = '')
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"license_plate" text NOT NULL,
	"assignment" text NOT NULL,
	"asset_id" uuid,
	"leased_vehicle_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicles_reference" CHECK (num_nonnulls("vehicles"."asset_id", "vehicles"."leased_vehicle_id") = 0 or ("vehicles"."assignment" = 'betrieblich' and num_nonnulls("vehicles"."asset_id", "vehicles"."leased_vehicle_id") = 1))
);
--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_reverses_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_leased_vehicle_id_leased_vehicles_id_fk" FOREIGN KEY ("leased_vehicle_id") REFERENCES "public"."leased_vehicles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trips_reverses" ON "trips" USING btree ("reverses_id");--> statement-breakpoint
CREATE INDEX "trips_vehicle" ON "trips" USING btree ("vehicle_id","start_km");