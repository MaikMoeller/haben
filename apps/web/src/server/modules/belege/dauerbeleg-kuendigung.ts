import { kuendigungstermin } from "@haben/core";
import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { type KuendigungAbhaken, TERMIN_VERALTET } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { type Dauerbeleg, DauerbelegError, lockVorlage } from "./dauerbelege.ts";

/**
 * Hakt die Kündigung zum angezeigten Vertragsende ab (#4050), auf Wunsch wird es das Ende des Dauerbelegs. Liegt kein Beleg mehr
 * bis dahin, ist er damit beendet, wie nach dem letzten Lauf. Angelegte Belege ändern sich nicht. `updatedAt` steigt nur mit dem
 * Ende: Danach baut die Seite ihr Formular neu auf, und der Haken allein soll nichts Getipptes verwerfen.
 */
export async function dauerbelegKuendigungAbhaken(actor: string, { id, vertragsende, endeEintragen }: KuendigungAbhaken, heute: string): Promise<Dauerbeleg> {
  return withActor(actor, async (tx) => {
    const vorlage = await lockVorlage(tx, id);
    if (vorlage.status === "beendet") throw new DauerbelegError("Der Dauerbeleg ist beendet.");
    if (kuendigungstermin(vorlage, heute)?.vertragsende !== vertragsende) throw new DauerbelegError(TERMIN_VERALTET);
    if (endeEintragen && vorlage.startDate !== null && vorlage.startDate > vertragsende)
      throw new DauerbelegError("Der Vertragsbeginn liegt nach dem Vertragsende.");
    const ende = endeEintragen
      ? { endDate: vertragsende, updatedAt: new Date(), ...(vorlage.nextDate > vertragsende ? { status: "beendet" as const } : {}) }
      : {};
    const [saved] = await tx
      .update(schema.recurringDocuments)
      .set({ noticeDoneFor: vertragsende, ...ende })
      .where(eq(schema.recurringDocuments.id, id))
      .returning();
    return saved!;
  });
}

/** Nimmt den Haken zurück; ein eingetragenes Ende bleibt */
export async function dauerbelegKuendigungOeffnen(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await lockVorlage(tx, id);
    await tx.update(schema.recurringDocuments).set({ noticeDoneFor: null }).where(eq(schema.recurringDocuments.id, id));
  });
}
