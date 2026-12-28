import { and, asc, eq, lte } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { isUniqueViolation, reportInternalError, userMessage } from "../../errors.ts";
import { MailError } from "../mail/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { finalizeInvoice } from "./invoice-finalize.ts";
import { sendInvoiceMailWithTemplate } from "./invoice-mail.ts";
import { anhaengeDer, createRecurringDraft, terminAngelegt } from "./recurring-attachments.ts";
import { RecurringChanged } from "./recurring-error.ts";
import { passtAufEineRechnung, type Teil, zusammenSchluessel } from "./recurring-merge.ts";
import { planRecurringRun } from "./recurring-schedule.ts";
import { rechnungenZurVorlage } from "./recurring-termin.ts";
import type { RecurringInvoice } from "./recurring.ts";
import type { UmsatzStand } from "./umsatzgrenze.ts";

/** Wer die Rechnungen eines Laufs im Audit-Log angelegt hat */
export const RECURRING_ACTOR = "system:wiederkehrend";

export interface RunResult {
  created: number;
  finalized: number;
  /** per E-Mail an den Kunden geschickt */
  mailed: number;
  errors: string[];
}

interface Lauf {
  today: string;
  umsatzStand: UmsatzStand;
  result: RunResult;
  /** Meldung je Vorlage für lastError */
  meldungen: Map<string, string>;
  /** Vorlagen, mit denen dieser Lauf fertig ist */
  erledigt: Set<string>;
}

interface Faellig {
  vorlage: RecurringInvoice;
  plan: ReturnType<typeof planRecurringRun>;
  rechnungAm: Awaited<ReturnType<typeof rechnungenZurVorlage>>;
}

/** Meldung für lastError: Fachfehler und Eingabefehler im Klartext, alles andere als „Interner Fehler“ mit der Fehler-ID der Zeile im Log */
function describe(error: unknown): string {
  const message = userMessage(error);
  return message ?? reportInternalError("Wiederkehrende Rechnung", error);
}

/** Die Termine der Vorlagen bleiben fällig; an jeder steht, warum */
async function gescheitert(lauf: Lauf, vorlagen: RecurringInvoice[], error: unknown): Promise<void> {
  const lastError = describe(error);
  for (const { id, name } of vorlagen) {
    lauf.erledigt.add(id);
    lauf.result.errors.push(`${name}: ${lastError}`);
    await withActor(RECURRING_ACTOR, (tx) =>
      tx.update(schema.recurringInvoices).set({ lastRunAt: new Date(), lastError }).where(eq(schema.recurringInvoices.id, id)),
    ).catch((e: unknown) => console.error("Wiederkehrende Rechnung: Fehler nicht gespeichert", e));
  }
}

function melden(lauf: Lauf, vorlagen: RecurringInvoice[], meldung: string): void {
  lauf.result.errors.push(`${vorlagen.map((v) => v.name).join(" + ")}: ${meldung}`);
  for (const { id } of vorlagen) lauf.meldungen.set(id, meldung);
}

/**
 * Die Vorlage und alle weiteren, die mit ihr zum Termin auf eine Rechnung kommen (#2462). Frühere Termine einer weiteren
 * entstehen vorher: Anhänge nur für die nächste Rechnung gehören an die früheste, und die Nummern folgen den Terminen.
 */
async function gemeinsam(erste: Faellig, alle: Faellig[], date: string, lauf: Lauf): Promise<Teil[]> {
  const teile: Teil[] = [{ vorlage: erste.vorlage, rechnung: await erste.rechnungAm(date) }];
  const schluessel = zusammenSchluessel(teile[0]!);
  for (const weitere of alle) {
    const { vorlage, plan, rechnungAm } = weitere;
    if (weitere === erste || vorlage.contactId !== erste.vorlage.contactId || !plan.dates.includes(date)) continue;
    if (lauf.erledigt.has(vorlage.id) || (await terminAngelegt(db, vorlage.id, date))) continue;
    // Einen Fehler meldet die Vorlage, wenn sie selbst dran ist
    const rechnung = await rechnungAm(date).catch(() => null);
    if (!rechnung) continue;
    const teil = { vorlage, rechnung };
    if (zusammenSchluessel(teil) !== schluessel) continue;
    if (!(await termineAnlegen(weitere, alle, lauf, date))) continue;
    const mitTeil = [...teile, teil];
    if (passtAufEineRechnung(mitTeil, await anhaengeDer(db, mitTeil))) teile.push(teil);
  }
  return teile;
}

/** Legt die offenen Termine der Vorlage an, mit `vor` nur die früheren; false, wenn einer gescheitert ist */
async function termineAnlegen(faellig: Faellig, alle: Faellig[], lauf: Lauf, vor?: string): Promise<boolean> {
  const { id } = faellig.vorlage;
  try {
    for (const date of faellig.plan.dates.filter((d) => vor === undefined || d < vor)) {
      if (await terminAngelegt(db, id, date)) continue;
      await anlegen(await gemeinsam(faellig, alle, date, lauf), date, lauf);
      if (lauf.erledigt.has(id)) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof RecurringChanged) throw error;
    // Der Lauf geht mit der nächsten Vorlage weiter; nextDate bleibt, schon angelegte Termine überspringt der nächste Lauf
    await gescheitert(lauf, [faellig.vorlage], error);
    return false;
  }
}

/**
 * Der Entwurf zum Termin; null, wenn nichts entstanden ist: schon angelegt oder gescheitert. Scheitert die gemeinsame
 * Rechnung, entsteht jede Vorlage für sich, sonst hielte eine kaputte die übrigen dauerhaft auf.
 */
async function entwerfen(teile: Teil[], date: string, lauf: Lauf): ReturnType<typeof createRecurringDraft> {
  try {
    return await createRecurringDraft(RECURRING_ACTOR, teile, date);
  } catch (error) {
    // Gleichzeitiger Lauf hat den Termin schon angelegt
    if (isUniqueViolation(error, "invoices_recurring_date") || isUniqueViolation(error, "recurring_invoice_merges_date")) return null;
    if (error instanceof RecurringChanged) throw error;
    if (teile.length === 1) await gescheitert(lauf, [teile[0]!.vorlage], error);
    else for (const teil of teile) await anlegen([teil], date, lauf);
    return null;
  }
}

/** Legt die Rechnung eines Termins an und schreibt sie fest und versendet sie, wenn das jede ihrer Vorlagen will */
async function anlegen(teile: Teil[], date: string, lauf: Lauf): Promise<void> {
  const entwurf = await entwerfen(teile, date, lauf);
  if (!entwurf) return;
  const { id, vorlagen } = entwurf;
  lauf.result.created++;
  if (!vorlagen.every((v) => v.mode === "festschreiben")) return;
  try {
    await finalizeInvoice(RECURRING_ACTOR, id, lauf.umsatzStand);
    lauf.result.finalized++;
  } catch (error) {
    // Entwurf bleibt stehen, damit nichts verloren geht
    return melden(lauf, vorlagen, `Rechnung vom ${date} als Entwurf angelegt, Festschreiben fehlgeschlagen: ${describe(error)}`);
  }
  if (!vorlagen.every((v) => v.sendByMail)) {
    const wollten = vorlagen.filter((v) => v.sendByMail);
    const grund = "Nicht jede zusammengefasste Vorlage versendet.";
    if (wollten.length > 0) melden(lauf, wollten, `Rechnung vom ${date} festgeschrieben, E-Mail nicht gesendet: ${grund}`);
    return;
  }
  try {
    const sent = await sendInvoiceMailWithTemplate(RECURRING_ACTOR, id, true);
    if (sent.ok) lauf.result.mailed++;
    else throw new MailError(sent.error ?? "unbekannter Fehler");
  } catch (error) {
    // Die Rechnung ist festgeschrieben; nur der Versand fehlt, von Hand auf der Rechnungsseite nachholbar
    melden(lauf, vorlagen, `Rechnung vom ${date} festgeschrieben, E-Mail nicht gesendet: ${describe(error)}`);
  }
}

/**
 * Rückt die Vorlage weiter, wenn alle ihre Termine angelegt sind. Hat sie seit dem Lesen jemand gespeichert, etwa während die
 * gemeinsame Rechnung verschickt wurde, plant der Lauf sie neu; ist sie danach nicht mehr dran, bleibt der gespeicherte Termin.
 */
async function abschliessen({ vorlage, plan }: Faellig, lauf: Lauf): Promise<void> {
  const { nextDate, active, calendarError } = plan;
  const lastError = [lauf.meldungen.get(vorlage.id), calendarError].filter(Boolean).join(" ") || null;
  const r = schema.recurringInvoices;
  await withActor(RECURRING_ACTOR, async (tx) => {
    const [stand] = await tx.select().from(r).where(eq(r.id, vorlage.id)).for("update");
    if (!stand) return;
    const gespeichert = stand.updatedAt.getTime() !== vorlage.updatedAt.getTime();
    if (gespeichert && stand.active && stand.nextDate <= lauf.today) throw new RecurringChanged("Die Vorlage wurde inzwischen geändert.");
    const umgestellt = gespeichert && stand.nextDate !== vorlage.nextDate;
    await tx
      .update(r)
      .set({
        nextDate: umgestellt ? stand.nextDate : nextDate,
        // Der Lauf beendet eine Vorlage nur (Enddatum, Kalender); aktiv schaltet er sie nie. Wer sie währenddessen pausiert hat, behält das.
        active: stand.active && (active || umgestellt),
        lastRunAt: new Date(),
        lastError,
      })
      .where(eq(r.id, vorlage.id));
  });
  if (calendarError) lauf.result.errors.push(`${vorlage.name}: ${calendarError}`);
  lauf.erledigt.add(vorlage.id);
}

/** Die fälligen Vorlagen nach nächstem Termin, Namen und id, sonst hinge an der Tabelle, welche die niedrigeren Nummern bekommt */
async function faellige(lauf: Lauf): Promise<Faellig[]> {
  const r = schema.recurringInvoices;
  const due = await db
    .select()
    .from(r)
    .where(and(eq(r.active, true), lte(r.nextDate, lauf.today)))
    .orderBy(asc(r.nextDate), asc(r.name), asc(r.id));
  const faellig: Faellig[] = [];
  for (const vorlage of due.filter((v) => !lauf.erledigt.has(v.id))) {
    try {
      const company = await loadCompany();
      const plan = planRecurringRun(vorlage, lauf.today, company.bundesland);
      faellig.push({ vorlage, plan, rechnungAm: await rechnungenZurVorlage(vorlage, company, lauf.today) });
    } catch (error) {
      await gescheitert(lauf, [vorlage], error);
    }
  }
  return faellig;
}

async function durchlauf(lauf: Lauf): Promise<void> {
  const alle = await faellige(lauf);
  for (const faellig of alle) {
    if (lauf.erledigt.has(faellig.vorlage.id) || !(await termineAnlegen(faellig, alle, lauf))) continue;
    try {
      await abschliessen(faellig, lauf);
    } catch (error) {
      if (error instanceof RecurringChanged) throw error;
      await gescheitert(lauf, [faellig.vorlage], error);
    }
  }
}

/**
 * Legt für alle fälligen Termine Rechnungen an, verpasste werden nachgeholt (je Termin mit seinem Datum).
 * Je Vorlage und Termin entsteht höchstens eine Rechnung (eindeutige Indizes), auch wenn zwei Läufe gleichzeitig starten.
 * Hat jemand eine Vorlage gespeichert, während der Lauf sie bearbeitet, entsteht der Rest mit dem neuen Stand.
 * `umsatzStand` braucht das Festschreiben für die Rückfrage zur Kleinunternehmergrenze (finalizeInvoice).
 */
export async function runDueRecurring(today: string, umsatzStand: UmsatzStand): Promise<RunResult> {
  const result: RunResult = { created: 0, finalized: 0, mailed: 0, errors: [] };
  const lauf: Lauf = { today, umsatzStand, result, meldungen: new Map(), erledigt: new Set() };
  for (;;) {
    try {
      await durchlauf(lauf);
      break;
    } catch (error) {
      if (!(error instanceof RecurringChanged)) throw error;
    }
  }
  // Ist eine Vorlage inzwischen pausiert oder nicht mehr fällig, bleibt nur die Meldung an ihr stehen
  const r = schema.recurringInvoices;
  for (const [id, lastError] of lauf.meldungen) {
    if (!lauf.erledigt.has(id)) await withActor(RECURRING_ACTOR, (tx) => tx.update(r).set({ lastRunAt: new Date(), lastError }).where(eq(r.id, id)));
  }
  return result;
}
