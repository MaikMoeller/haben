-- Echtübermittlungen, die beim Umstieg noch als laufend stehen (#2941): Der alte Stand hielt nicht fest, ob ERiC die Daten
-- schon hatte. Sie gelten als übergeben, damit das Aufräumen sie als unklar abschließt und nicht als „nichts gesendet“.
SELECT set_config('haben.actor', 'system:migration', true);
--> statement-breakpoint
UPDATE elster_jobs SET handed_over_at = created_at WHERE operation = 'send' AND status = 'running' AND handed_over_at IS NULL;
