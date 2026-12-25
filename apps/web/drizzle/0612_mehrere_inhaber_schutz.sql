-- Mehrere Inhaber im Standardmodus (#3937). Die Trigger ersetzen den Index user_inhaber_single: Ein aktiver Inhaber bleibt
-- immer übrig, und einen weiteren gibt es nur über eine Einladung. Beides gilt auch bei zwei gleichzeitigen Aufrufen.

-- Änderungen an Rolle und Sperre laufen nacheinander. Je Anweisung und nicht je Zeile, damit diese Sperre vor den
-- Zeilensperren kommt und zwei Aufrufe nicht gegenseitig aufeinander warten. Die App nimmt sie in withManagement (Modul zugang).
CREATE FUNCTION haben_inhaber_sperre() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('haben:inhaber', 0));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER user_inhaber_sperre BEFORE INSERT OR UPDATE OF role, locked_at OR DELETE ON "user"
  FOR EACH STATEMENT EXECUTE FUNCTION haben_inhaber_sperre();
--> statement-breakpoint
CREATE FUNCTION haben_letzter_inhaber() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Sieht, was der Aufruf vor der Sperre geändert hat: Unter REPEATABLE READ lehnt schon das Audit-Log jede Änderung ab
  IF NOT EXISTS (SELECT 1 FROM "user" WHERE role = 'inhaber' AND locked_at IS NULL AND id <> OLD.id) THEN
    RAISE EXCEPTION 'Der letzte aktive Inhaber lässt sich weder sperren noch entfernen' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER user_letzter_inhaber_gesperrt BEFORE UPDATE OF locked_at ON "user"
  FOR EACH ROW WHEN (OLD.role = 'inhaber' AND OLD.locked_at IS NULL AND NEW.locked_at IS NOT NULL)
  EXECUTE FUNCTION haben_letzter_inhaber();
--> statement-breakpoint
CREATE TRIGGER user_letzter_inhaber_entfernt BEFORE DELETE ON "user"
  FOR EACH ROW WHEN (OLD.role = 'inhaber' AND OLD.locked_at IS NULL)
  EXECUTE FUNCTION haben_letzter_inhaber();
--> statement-breakpoint
CREATE FUNCTION haben_weiterer_inhaber() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Die Einladung ist schon eingelöst, trägt aber noch kein Konto: So reicht jede für genau einen Inhaber. Wer eingeladen
  -- hat, ist noch aktiver Inhaber; wurde er zwischen Einlösen und Anlegen gesperrt, entsteht kein Konto mehr
  IF EXISTS (SELECT 1 FROM "user" WHERE role = 'inhaber' AND id <> NEW.id) AND NOT EXISTS (
    SELECT 1 FROM invitations i JOIN "user" u ON u.id = i.created_by AND u.role = 'inhaber' AND u.locked_at IS NULL
    WHERE i.role = 'inhaber' AND i.accepted_at IS NOT NULL AND i.accepted_email = NEW.email AND i.user_id IS NULL AND i.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Einen weiteren Inhaber gibt es nur über eine Einladung' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER user_weiterer_inhaber BEFORE INSERT ON "user"
  FOR EACH ROW WHEN (NEW.role = 'inhaber')
  EXECUTE FUNCTION haben_weiterer_inhaber();
--> statement-breakpoint
-- Wie 0186, aber ein vorhandener Inhaber lässt sich auch dann wiederherstellen, wenn es weitere gibt. Ein Konto ohne lokale
-- Rolle wird weiterhin nur Inhaber, solange es keinen gibt.
CREATE OR REPLACE FUNCTION haben_prepare_local_owner(target_id text) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  target_role text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(114767471930881) THEN
    RAISE EXCEPTION 'Haben läuft noch. Alle Instanzen stoppen';
  END IF;
  IF current_setting('haben.actor', true) IS DISTINCT FROM 'system:local-owner-recovery' THEN
    RAISE EXCEPTION 'Lokale Vorbereitung verlangt den Betreiberkontext';
  END IF;
  SELECT role INTO target_role FROM "user" WHERE id=target_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Konto nicht gefunden'; END IF;
  IF target_role IS DISTINCT FROM 'inhaber' AND EXISTS (SELECT 1 FROM "user" WHERE role='inhaber') THEN
    RAISE EXCEPTION 'Anderen lokalen Inhaber nicht ersetzen';
  END IF;
  INSERT INTO local_owner_recoveries(user_id,transaction_id) VALUES(target_id,pg_current_xact_id()::text);
  UPDATE "user" SET role='inhaber', locked_at=NULL WHERE id=target_id;
END;
$$;
