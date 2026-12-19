CREATE TABLE "abruf_laeufe" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"anbieter" text NOT NULL,
	"verbindung_id" text,
	"verbindung_name" text,
	"ausloeser" text NOT NULL,
	"gestartet_am" timestamp with time zone NOT NULL,
	"beendet_am" timestamp with time zone NOT NULL,
	"ergebnis" text NOT NULL,
	"neue_umsaetze" integer DEFAULT 0 NOT NULL,
	"neue_kurse" integer DEFAULT 0 NOT NULL,
	"geaenderte_kurse" integer DEFAULT 0 NOT NULL,
	"meldung" text,
	"bezug" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "abruf_laeufe_anbieter" CHECK ("abruf_laeufe"."anbieter" in ('amazon', 'etsy', 'paypal', 'stripe', 'ebay', 'bank', 'wechselkurse')),
	CONSTRAINT "abruf_laeufe_ausloeser" CHECK ("abruf_laeufe"."ausloeser" in ('zeitplan', 'hand')),
	CONSTRAINT "abruf_laeufe_ergebnis" CHECK ("abruf_laeufe"."ergebnis" in ('ok', 'nichts_neu', 'teilweise', 'fehler')),
	CONSTRAINT "abruf_laeufe_zeit" CHECK ("abruf_laeufe"."beendet_am" >= "abruf_laeufe"."gestartet_am"),
	CONSTRAINT "abruf_laeufe_zahlen" CHECK ("abruf_laeufe"."neue_umsaetze" >= 0 and "abruf_laeufe"."neue_kurse" >= 0 and "abruf_laeufe"."geaenderte_kurse" >= 0),
	CONSTRAINT "abruf_laeufe_umsaetze_nur_umsatz" CHECK ("abruf_laeufe"."anbieter" <> 'wechselkurse' or "abruf_laeufe"."neue_umsaetze" = 0),
	CONSTRAINT "abruf_laeufe_kurse_nur_kurse" CHECK ("abruf_laeufe"."anbieter" = 'wechselkurse' or ("abruf_laeufe"."neue_kurse" = 0 and "abruf_laeufe"."geaenderte_kurse" = 0)),
	CONSTRAINT "abruf_laeufe_meldung" CHECK ("abruf_laeufe"."ergebnis" not in ('teilweise', 'fehler') or "abruf_laeufe"."meldung" is not null),
	CONSTRAINT "abruf_laeufe_verbindung" CHECK ("abruf_laeufe"."anbieter" = 'wechselkurse' or "abruf_laeufe"."verbindung_name" is not null),
	CONSTRAINT "abruf_laeufe_bezug" CHECK (jsonb_typeof("abruf_laeufe"."bezug") = 'array')
);
--> statement-breakpoint
CREATE INDEX "abruf_laeufe_zeit" ON "abruf_laeufe" USING btree ("gestartet_am","id");