-- Logo und Briefpapier gehören zum Markenprofil (#245): die bisherigen ins Standardprofil, danach die eigenen Tabellen weg.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
-- Ohne gespeicherte Gestaltung gab es kein Profil. Leere Einstellungen gelten wie bisher als die Vorgaben (designWithDefaults)
INSERT INTO "letterhead_profiles" ("name", "is_default", "settings")
SELECT 'Standard', true, '{}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "letterhead_profiles" WHERE "is_default")
  AND (EXISTS (SELECT 1 FROM "company_logo") OR EXISTS (SELECT 1 FROM "letterhead_background"));
--> statement-breakpoint
UPDATE "letterhead_profiles" AS p SET "logo" = l."logo", "logo_format" = l."format", "logo_sha256" = l."sha256"
FROM "company_logo" AS l WHERE p."is_default";
--> statement-breakpoint
UPDATE "letterhead_profiles" AS p SET "background" = b."background", "background_format" = b."format", "background_sha256" = b."sha256"
FROM "letterhead_background" AS b WHERE p."is_default";
--> statement-breakpoint
DROP TABLE "company_logo" CASCADE;--> statement-breakpoint
DROP TABLE "letterhead_background" CASCADE;
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
