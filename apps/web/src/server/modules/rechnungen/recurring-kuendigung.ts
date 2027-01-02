import { kuendigungstermin, letzteRechnungNachKuendigung } from "@haben/core";
import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { type KuendigungAbhaken, TERMIN_VERALTET } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { RecurringConflict, RecurringError } from "./recurring-error.ts";

async function lockVorlage(tx: Tx, id: string) {
  const [vorlage] = await tx.select().from(schema.recurringInvoices).where(eq(schema.recurringInvoices.id, id)).for("update");
  if (!vorlage) throw new RecurringError("Vorlage nicht gefunden.");
  return vorlage;
}

/**
 * Hakt die Kündigung zum angezeigten Vertragsende ab (#4050), auf Wunsch wird es „Letzte Rechnung bis“. Wer im Nachhinein
 * abrechnet, bekommt dort den Tag der Rechnung über den letzten Zeitraum (#4643). Liegt keine Rechnung mehr bis dahin, wird die
 * Vorlage inaktiv, wie nach dem letzten Lauf. Erzeugte Rechnungen ändern sich nicht. `updatedAt` steigt nur mit dem Ende: Danach
 * baut die Seite ihr Formular neu auf, und der Haken allein soll nichts Getipptes verwerfen.
 */
export async function recurringKuendigungAbhaken(actor: string, { id, vertragsende, endeEintragen }: KuendigungAbhaken, heute: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const vorlage = await lockVorlage(tx, id);
    if (!vorlage.active) throw new RecurringConflict("Die Vorlage ist nicht aktiv.");
    if (kuendigungstermin(vorlage, heute)?.vertragsende !== vertragsende) throw new RecurringConflict(TERMIN_VERALTET);
    const { bis } = letzteRechnungNachKuendigung(vorlage, vertragsende);
    const ende = endeEintragen ? { endDate: bis, updatedAt: new Date(), ...(vorlage.nextDate > bis ? { active: false } : {}) } : {};
    await tx
      .update(schema.recurringInvoices)
      .set({ noticeDoneFor: vertragsende, ...ende })
      .where(eq(schema.recurringInvoices.id, id));
  });
}

/** Nimmt den Haken zurück; ein eingetragenes Ende bleibt */
export async function recurringKuendigungOeffnen(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await lockVorlage(tx, id);
    await tx.update(schema.recurringInvoices).set({ noticeDoneFor: null }).where(eq(schema.recurringInvoices.id, id));
  });
}
