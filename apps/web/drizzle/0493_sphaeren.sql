ALTER TABLE "company" ADD COLUMN "sphaeren" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cost_centers" ADD COLUMN "sphaere" text;--> statement-breakpoint
ALTER TABLE "cost_centers" ADD CONSTRAINT "cost_centers_sphaere" CHECK ("cost_centers"."sphaere" is null or ("cost_centers"."dimension" = 'kost1' and
        "cost_centers"."sphaere" in ('ideell', 'vermoegensverwaltung', 'zweckbetrieb', 'wirtschaftlich', 'sammelposten') and
        "cost_centers"."sphaere" = case
        when "cost_centers"."code" = '1' then 'ideell'
        when "cost_centers"."code" = '2' then 'vermoegensverwaltung'
        when "cost_centers"."code" ~ '^3[1-9]?$' then 'zweckbetrieb'
        when "cost_centers"."code" ~ '^4[1-9]?$' then 'wirtschaftlich'
        when "cost_centers"."code" = '9' then 'sammelposten'
        else "cost_centers"."sphaere" end));