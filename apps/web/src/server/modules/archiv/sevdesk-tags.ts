import { desc, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { legacyTagsByObject } from "./sevdesk-zusatzdaten.ts";
import { importControllersFor } from "./umzug-lauf.ts";
import { importLegacyContactTags, recordTags, writeLegacyContactTags } from "./umzug-tags.ts";

/*
 * Tags aus sevDesk an die Kontakte (#2377), gelesen aus dem Archiv (sevdesk_list_snapshots), nicht über die API. So bekommen
 * auch Umzüge ihre Tags, die fertig waren, bevor Haben Tags hatte, selbst wenn das Konto in sevDesk gekündigt ist.
 */

const CONTACT = "Contact/";
const ACTOR = "system:sevdesk-tags";

/** Tag-Namen je Kennung des Kontakts in sevDesk */
async function legacyContactTags(): Promise<Map<string, string[]>> {
  const byObject = await legacyTagsByObject();
  return new Map([...byObject].flatMap(([key, names]) => (key.startsWith(CONTACT) ? [[key.slice(CONTACT.length), names] as const] : [])));
}

/** Schritt des Umzugs, nach dem Abruf der Listen ins Archiv */
export const importSevdeskContactTags = (actor: string, progress: LexofficeImportProgress) =>
  importLegacyContactTags(actor, "sevdesk", legacyContactTags, progress);

/**
 * Einmal nach dem Start: holt den Schritt für einen Umzug nach, der ihn noch nicht kannte oder davor abbrach. Ob er lief,
 * steht am letzten Lauf (`contactTags`). Ein Abruf, der in diesem Prozess läuft, macht ihn selbst; steht einer nur noch
 * in der Datenbank auf „läuft“, hat ihn der Neustart abgebrochen, und der Schritt wird nachgeholt.
 */
export async function catchUpSevdeskContactTags(): Promise<void> {
  const imports = schema.lexofficeImports;
  const [run] = await db
    .select({ id: imports.id, progress: imports.progress })
    .from(imports)
    .where(eq(imports.source, "sevdesk"))
    .orderBy(desc(imports.startedAt))
    .limit(1);
  if (!run || importControllersFor("sevdesk").has(run.id) || run.progress.contactTags !== undefined) return;
  const tags = await legacyContactTags();
  if (tags.size === 0) return;
  await withActor(ACTOR, async (tx) => {
    // Gesperrt neu lesen: Was ein Abruf inzwischen in den Lauf geschrieben hat, bleibt stehen. Ohne `key`, damit er weiter
    // Zeilen zum Lauf einfügen kann (Fremdschlüssel) und sich nicht mit dem Nachholen verklemmt
    const [current] = await tx.select({ progress: imports.progress }).from(imports).where(eq(imports.id, run.id)).for("no key update");
    if (!current || current.progress.contactTags !== undefined) return;
    recordTags(current.progress, "sevdesk", await writeLegacyContactTags(tx, "sevdesk", tags));
    await tx.update(imports).set({ progress: current.progress }).where(eq(imports.id, run.id));
  });
}
