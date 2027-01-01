-- Eigene Buchungsregeln fließen nicht in die Lernhistorie ein (#4497): Sonst lehrte eine schmale Regel alle Umsätze
-- derselben Gegenpartei. Die Spalte bleibt bei Bestandszeilen leer; neue Regelbuchungen tragen true.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
SELECT haben_migration_begin();
--> statement-breakpoint
ALTER TABLE "allocations" ADD COLUMN "from_rule" boolean;
--> statement-breakpoint
DO $$
DECLARE
  spec jsonb := '{
    "tabelle": "allocations"
  }';
BEGIN
  EXECUTE haben_seal_builder_sql('haben_doc_allocations_2', spec);
  PERFORM haben_seal_format('allocations', 'haben_doc_allocations_2', haben_seal_paths('allocations', spec));
END;
$$;
--> statement-breakpoint
SELECT haben_migration_check();
--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
