-- Dauerbelege (#355): Die Kategorie steht nur noch an der Position. Eine Position ohne eigene buchte bisher auf die
-- Kategorie der Vorlage (dauerbelegPositionen); die Migration schreibt sie in diese Positionen, danach entfällt die Spalte.
SELECT set_config('haben.actor', 'system:migration', true);--> statement-breakpoint
UPDATE "recurring_documents" SET "amounts" = (
  SELECT jsonb_agg(CASE WHEN zeile->>'category' IS NULL THEN zeile || jsonb_build_object('category', "category") ELSE zeile END ORDER BY nr)
  FROM jsonb_array_elements("amounts") WITH ORDINALITY AS t(zeile, nr)
) WHERE EXISTS (SELECT 1 FROM jsonb_array_elements("amounts") AS e(zeile) WHERE zeile->>'category' IS NULL);--> statement-breakpoint
ALTER TABLE "recurring_documents" DROP COLUMN "category";--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
