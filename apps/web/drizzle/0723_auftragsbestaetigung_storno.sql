CREATE TABLE "order_confirmation_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_confirmation_id" uuid NOT NULL,
	"date" date NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_confirmation_cancellations_order_confirmation_id_unique" UNIQUE("order_confirmation_id")
);
--> statement-breakpoint
ALTER TABLE "order_confirmation_cancellations" ADD CONSTRAINT "order_confirmation_cancellations_order_confirmation_id_order_confirmations_id_fk" FOREIGN KEY ("order_confirmation_id") REFERENCES "public"."order_confirmations"("id") ON DELETE no action ON UPDATE no action;