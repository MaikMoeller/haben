CREATE TABLE "betriebe" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"einkunftsart" text,
	"is_fallback" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "betriebe_name" CHECK (length(btrim("betriebe"."name")) between 1 and 80),
	CONSTRAINT "betriebe_einkunftsart" CHECK ("betriebe"."einkunftsart" is null or "betriebe"."einkunftsart" in ('gewerbe', 'selbstaendig'))
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "mehrere_betriebe" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cost_centers" ADD COLUMN "betrieb_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "betriebe_name_key" ON "betriebe" USING btree (lower(btrim("name")));--> statement-breakpoint
CREATE UNIQUE INDEX "betriebe_is_fallback_key" ON "betriebe" USING btree ("is_fallback") WHERE "betriebe"."is_fallback";--> statement-breakpoint
ALTER TABLE "cost_centers" ADD CONSTRAINT "cost_centers_betrieb_id_betriebe_id_fk" FOREIGN KEY ("betrieb_id") REFERENCES "public"."betriebe"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_centers" ADD CONSTRAINT "cost_centers_betrieb" CHECK ("cost_centers"."betrieb_id" is null or ("cost_centers"."dimension" = 'kost1' and "cost_centers"."sphaere" is null));