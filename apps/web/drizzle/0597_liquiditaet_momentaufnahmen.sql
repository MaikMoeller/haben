CREATE TABLE "liquidity_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"week" date NOT NULL,
	"start_balance" bigint NOT NULL,
	"account_ids" jsonb NOT NULL,
	"daily_balances" bigint[] NOT NULL,
	"weeks" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "liquidity_snapshots_week_of_date" CHECK ("liquidity_snapshots"."week" = "liquidity_snapshots"."date" - (extract(isodow from "liquidity_snapshots"."date")::int - 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "liquidity_snapshots_week" ON "liquidity_snapshots" USING btree ("week");