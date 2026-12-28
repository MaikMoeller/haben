CREATE TABLE "asset_additions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"document_asset_number" smallint NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_additions_amount_positive" CHECK ("asset_additions"."amount" > 0),
	CONSTRAINT "asset_additions_document_asset_number" CHECK ("asset_additions"."document_asset_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "asset_additions" ADD CONSTRAINT "asset_additions_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_additions" ADD CONSTRAINT "asset_additions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_additions_document" ON "asset_additions" USING btree ("document_id","document_asset_number");--> statement-breakpoint
CREATE INDEX "asset_additions_asset" ON "asset_additions" USING btree ("asset_id");