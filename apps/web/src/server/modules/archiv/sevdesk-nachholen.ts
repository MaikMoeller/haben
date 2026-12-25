import { desc, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { importControllersFor } from "./umzug-lauf.ts";

/**
 * Schritt eines Umzugs aus sevDesk, der nur das Archiv braucht, einmal nach dem Start nachholen: für einen Umzug, der ihn
 * noch nicht kannte oder davor abbrach (#2377, #2378). Ob er lief, steht am letzten Lauf (`marker`). Ein Abruf, der in
 * diesem Prozess läuft, macht ihn selbst; steht einer nur noch in der Datenbank auf „läuft“, hat ihn der Neustart
 * abgebrochen, und der Schritt wird nachgeholt. `load` ergibt null, wenn das Archiv nichts dafür hat.
 */
export async function catchUpSevdeskStep<T>(
  actor: string,
  marker: "contactTags" | "contactNotes",
  load: () => Promise<T | null>,
  write: (tx: Tx, progress: LexofficeImportProgress, data: T) => Promise<void>,
): Promise<void> {
  const imports = schema.lexofficeImports;
  const [run] = await db
    .select({ id: imports.id, progress: imports.progress })
    .from(imports)
    .where(eq(imports.source, "sevdesk"))
    .orderBy(desc(imports.startedAt))
    .limit(1);
  if (!run || importControllersFor("sevdesk").has(run.id) || run.progress[marker] !== undefined) return;
  const data = await load();
  if (data === null) return;
  await withActor(actor, async (tx) => {
    // Gesperrt neu lesen: Was ein Abruf inzwischen in den Lauf geschrieben hat, bleibt stehen. Ohne `key`, damit er weiter
    // Zeilen zum Lauf einfügen kann (Fremdschlüssel) und sich nicht mit dem Nachholen verklemmt
    const [current] = await tx.select({ progress: imports.progress }).from(imports).where(eq(imports.id, run.id)).for("no key update");
    if (!current || current.progress[marker] !== undefined) return;
    await write(tx, current.progress, data);
    await tx.update(imports).set({ progress: current.progress }).where(eq(imports.id, run.id));
  });
}
