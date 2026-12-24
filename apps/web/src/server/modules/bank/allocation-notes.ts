import { istDirektbuchung, NOTIZ_MAX_ZEICHEN } from "@haben/core";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { BankError } from "./bank-error.ts";

/** Notiz zur Direktbuchung (#2438): steht neben der versiegelten Zuordnung, jede Änderung als neue Zeile */

export const noteSchema = z.string().trim().max(NOTIZ_MAX_ZEICHEN, `Die Notiz hat höchstens ${NOTIZ_MAX_ZEICHEN} Zeichen.`);

/** Hängt die Notiz an eine eben gebuchte oder gesperrte Zuordnung an; nur innerhalb von `withActor` */
export async function addNote(tx: Tx, allocation: Parameters<typeof istDirektbuchung>[0] & { id: string }, note: string): Promise<void> {
  if (!istDirektbuchung(allocation)) throw new BankError("Eine Notiz gibt es nur an direkt gebuchten Zuordnungen.");
  await tx.insert(schema.allocationNotes).values({
    allocationId: allocation.id,
    note: note.trim(),
    createdBy: sql<string>`current_setting('haben.actor')`,
  });
}

/** Ergänzt oder ändert die Notiz; leer entfernt sie */
export async function saveAllocationNote(actor: string, allocationId: string, input: string): Promise<void> {
  const parsed = noteSchema.safeParse(input);
  if (!parsed.success) throw new BankError(parsed.error.issues[0]!.message);
  await withActor(actor, async (tx) => {
    // Dieselbe Sperre wie reverseAllocationIn: Nach der Aufhebung lässt sich die Notiz nicht mehr ändern
    const a = schema.allocations;
    const [row] = await tx.select().from(a).where(eq(a.id, allocationId)).for("update");
    if (!row) throw new BankError("Zuordnung nicht gefunden.");
    const [reversed] = await tx.select({ id: a.id }).from(a).where(eq(a.reversesId, allocationId));
    if (reversed) throw new BankError("Die Zuordnung ist bereits aufgehoben.");
    const bisher = (await allocationNotes([allocationId], tx)).get(allocationId) ?? "";
    if (bisher === parsed.data) return;
    await addNote(tx, row, parsed.data);
  });
}

/** Geltende Notiz je Zuordnung: die jüngste Zeile, entfernte fehlen */
export async function allocationNotes(ids: string[], tx: Tx | typeof db = db): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const n = schema.allocationNotes;
  const rows = await tx.select({ allocationId: n.allocationId, note: n.note }).from(n).where(inArray(n.allocationId, ids)).orderBy(asc(n.seq));
  const geltend = new Map(rows.map((r) => [r.allocationId, r.note]));
  return new Map([...geltend].filter(([, note]) => note !== ""));
}
