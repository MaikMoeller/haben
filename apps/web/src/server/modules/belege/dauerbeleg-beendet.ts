/**
 * Die beendete Vorlage ändern, bevor sie fortgesetzt wird (#3111): Nur das Ende und die Datei lassen sich verschieben,
 * alles andere erst nach dem Fortsetzen (setDauerbelegStatus). Braucht die Teile aus `dauerbelege.ts`, die eine Vorlage
 * Sperren und eine Datei ablegen; kommt daher in eine eigene Datei.
 */
import { dauerbelegEndeProbleme } from "@haben/core";
import { eq } from "drizzle-orm";
import { removeFiles } from "../../datei-entfernen.ts";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { deliverSoon } from "../ablage/index.ts";
import { neueDateiSeit } from "./dauerbeleg-datei.ts";
import { DauerbelegError, type Dauerbeleg, type DauerbelegFile, lockVorlage, storeContract, unusedFile } from "./dauerbelege.ts";

export interface BeendetAendernInput {
  /** Neues Ende; `undefined` lässt es stehen, `null` macht die Vorlage unbefristet */
  endDate?: string | null;
  file?: DauerbelegFile | null;
}

/**
 * Solange eine Vorlage beendet ist, lassen sich nur das Ende und die Datei ändern (#3111): Wer verlängert, verschiebt
 * zuerst das Ende und setzt dann fort. Die Ende-Regeln gelten nur, wenn das Ende wirklich neu ist: Bei „Endet nach dem“
 * beendeten Vorlagen steht `nextDate` schon auf dem Termin danach, und eine neue Datei allein darf daran nicht scheitern.
 */
export async function beendetAendern(actor: string, id: string, eingabe: BeendetAendernInput): Promise<Dauerbeleg> {
  const { endDate, file = null } = eingabe;
  const { updated, unused } = await withActor(actor, async (tx) => {
    const previous = await lockVorlage(tx, id);
    if (previous.status !== "beendet") throw new DauerbelegError("Nur ein beendeter Dauerbeleg lässt sich so ändern.");
    const endGeaendert = endDate !== undefined && endDate !== previous.endDate;
    if (!endGeaendert && !file) throw new DauerbelegError("Verschiebe das Ende oder lade eine Datei hoch.");
    if (endGeaendert) {
      const probleme = dauerbelegEndeProbleme({ ...previous, endDate: endDate ?? null });
      if (probleme.length > 0) throw new DauerbelegError(probleme.join(" "));
    }
    const contract = file ? await storeContract(tx, file) : {};
    const [saved] = await tx
      .update(schema.recurringDocuments)
      .set({ ...(endGeaendert ? { endDate: endDate ?? null } : {}), ...contract, ...neueDateiSeit(contract, previous), updatedAt: new Date() })
      .where(eq(schema.recurringDocuments.id, id))
      .returning();
    const replaced = file && previous.sha256 && previous.sha256 !== saved!.sha256 ? await unusedFile(tx, previous.sha256) : null;
    return { updated: saved!, unused: replaced };
  });
  if (file) deliverSoon();
  if (unused) await removeFiles([unused]);
  return updated;
}
