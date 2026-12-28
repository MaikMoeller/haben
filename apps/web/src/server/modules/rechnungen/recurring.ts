import {
  invoiceRecurrenceDueDate,
  invoiceRecurrenceSchedule,
  RECURRING_CALENDAR_ERROR,
  RECURRING_DUE_DATE_ERROR,
  RECURRENCE_KEYS,
  type Recurrence,
  recurrenceParts,
} from "@haben/core";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { ohneEuKunde } from "../../../lib/eu-kunde.ts";
import { REFERENZ_FELDER } from "../../../lib/referenzen.ts";
import { withActor } from "../../db/actor.ts";
import { laufzeitSpalten } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { hatKostenstellenwahl, pruefeVorlagenKostenstellen } from "./recurring-cost-centers.ts";
import { savedReferences } from "./order-references.ts";
import { referenzenFuerNeuenKunden } from "./kontakt-referenzen.ts";
import { pflichtfeldIssues } from "./pflichtfeld-pruefung.ts";
import { recurringInputSchema, type recurringPatchSchema, type RecurringInput } from "./recurring-schema.ts";
import { contactPersonProblem, contactRoleProblem, markenprofilProblem } from "../stammdaten/index.ts";
import { effectivePriceMode } from "./draft-schema.ts";
import { removeFiles, unusedFiles } from "./attachment-store.ts";
import { recurringAttachmentFiles } from "./recurring-attachments.ts";
import { RecurringConflict, RecurringError } from "./recurring-error.ts";
import { outgoingTaxColumns } from "./tax-details.ts";

export { invoiceForDate } from "./recurring-invoice-for-date.ts";
export { RecurringConflict, RecurringError } from "./recurring-error.ts";
export { recurringInputSchema, type RecurringInput } from "./recurring-schema.ts";

export type RecurringInvoice = typeof schema.recurringInvoices.$inferSelect;

export { RECURRING_ACTOR, runDueRecurring, type RunResult } from "./recurring-run.ts";

const isoDate = z.iso.date();

function checkDates(nextDate: string, endDate: string | null) {
  if (endDate && endDate < nextDate) throw new RecurringError("Das Enddatum liegt vor dem nächsten Termin.");
}

function checkCalendar({ nextDate, recurrence, servicePeriod }: Pick<RecurringInput, "nextDate" | "recurrence" | "servicePeriod">) {
  if (!invoiceRecurrenceSchedule(nextDate, recurrence, servicePeriod)?.nextDate) {
    throw new RecurringError(RECURRING_CALENDAR_ERROR, { felder: ["recurrence"] });
  }
}

function checkDueDate({ nextDate, paymentTermDays }: Pick<RecurringInput, "nextDate" | "paymentTermDays">) {
  // Am Jahresende gibt es keine landesspezifischen Feiertage, die über die Kalendergrenze verschieben.
  if (!invoiceRecurrenceDueDate(nextDate, paymentTermDays, null)) {
    throw new RecurringError(RECURRING_DUE_DATE_ERROR, { felder: ["paymentTermDays"] });
  }
}

function values(raw: RecurringInput) {
  const { laufzeit, ...input } = recurringInputSchema.parse(raw);
  checkDates(input.nextDate, input.endDate);
  checkCalendar(input);
  checkDueDate(input);
  return {
    ...input,
    ...laufzeitSpalten(laufzeit),
    ...savedReferences(input),
    ...outgoingTaxColumns(input),
    priceMode: effectivePriceMode(input),
    sendByMail: input.mode === "festschreiben" && input.sendByMail,
    anchorDay: Number(input.nextDate.slice(8, 10)),
    updatedAt: new Date(),
  };
}

/** Vorlagen mit Name und Markenprofil des Kunden; mit `id` nur diese. Bei gleichem Termin nach Namen und id, sonst hinge die Reihenfolge an der Tabelle */
export async function listRecurring(id?: string) {
  const r = schema.recurringInvoices;
  return db
    .select({ recurring: r, contactName: schema.contacts.name, contactLetterheadProfileId: schema.contacts.letterheadProfileId })
    .from(r)
    .innerJoin(schema.contacts, eq(schema.contacts.id, r.contactId))
    .where(id ? eq(r.id, id) : undefined)
    .orderBy(desc(r.active), asc(r.nextDate), asc(r.name), asc(r.id));
}

export async function getRecurring(id: string) {
  const [recurring] = await db.select().from(schema.recurringInvoices).where(eq(schema.recurringInvoices.id, id));
  if (!recurring) return null;
  const i = schema.invoices;
  const m = schema.recurringInvoiceMerges;
  const felder = { id: i.id, number: i.number, status: i.status, issueDate: i.issueDate, gross: i.gross };
  const eigene = await db
    .select({ ...felder, recurringDate: i.recurringDate })
    .from(i)
    .where(eq(i.recurringId, id));
  // Rechnungen, in die der Lauf die Vorlage mit anderen zusammengefasst hat (#2462)
  const gemeinsame = await db
    .select({ ...felder, recurringDate: m.recurringDate })
    .from(m)
    .innerJoin(i, eq(i.id, m.invoiceId))
    .where(eq(m.recurringId, id));
  const invoices = [...eigene, ...gemeinsame].sort((a, b) => (b.recurringDate ?? "").localeCompare(a.recurringDate ?? ""));
  return { recurring, invoices };
}

/** Rechnungen, in die der Lauf diese Vorlage als weitere zusammengefasst hat (#2462); die erste steht an der Rechnung */
export async function invoiceIdsMergedFrom(recurringId: string): Promise<string[]> {
  const m = schema.recurringInvoiceMerges;
  const rows = await db.select({ id: m.invoiceId }).from(m).where(eq(m.recurringId, recurringId));
  return rows.map((row) => row.id);
}

/** Vorlagen gehören zu Kunden; ein Lieferant oder ein unbekannter Kontakt passt nicht */
async function checkCustomer(tx: Tx, contactId: string) {
  const problem = await contactRoleProblem(tx, contactId, "kunde");
  if (problem) throw new RecurringError(problem);
}

/** Ein gewähltes Markenprofil muss es geben (#245) */
async function checkProfil(tx: Tx, profil: string | null | undefined) {
  const problem = await markenprofilProblem(tx, profil);
  if (problem) throw new RecurringError(problem, { felder: ["letterheadProfileId"] });
}

/** Ein gewählter Ansprechpartner gehört zum Kunden und ist aktiv; `bisher` darf inzwischen deaktiviert sein (#3465) */
async function checkAnsprechpartner(tx: Tx, contactId: string, person: string | null | undefined, bisher: string | null = null) {
  const problem = await contactPersonProblem(tx, contactId, person ?? null, bisher);
  if (problem) throw new RecurringError(problem, { felder: ["contactPersonId"] });
}

/** Zum Festschreiben braucht jede Position ihre Pflichtfelder (#1142), sonst bliebe jede Rechnung daraus als Entwurf stehen */
async function checkPflichtfelder(tx: Tx, { active, mode, lines, groupedNumbering }: Pick<RecurringInvoice, "active" | "mode" | "lines" | "groupedNumbering">) {
  if (!active || mode !== "festschreiben") return;
  const issues = await pflichtfeldIssues(tx, lines, groupedNumbering);
  if (issues.length > 0) throw new RecurringError(`${issues.join(", ")}.`, { felder: ["lines"] });
}

export async function createRecurring(actor: string, input: RecurringInput): Promise<RecurringInvoice> {
  return withActor(actor, async (tx) => {
    const row = values(input);
    await checkCustomer(tx, row.contactId);
    await checkProfil(tx, row.letterheadProfileId);
    await checkAnsprechpartner(tx, row.contactId, row.contactPersonId);
    await pruefeVorlagenKostenstellen(tx, row.lines);
    await checkPflichtfelder(tx, row);
    const [created] = await tx.insert(schema.recurringInvoices).values(row).returning();
    return created!;
  });
}

export async function updateRecurring(actor: string, id: string, input: RecurringInput): Promise<RecurringInvoice> {
  const row = { ...values(input), lastError: null };
  const updated = await saveRecurringUpdate(actor, id, () => row);
  if (!updated) throw new RecurringError("Vorlage nicht gefunden.");
  return updated;
}

export function patchPausedRecurring(actor: string, id: string, input: z.output<typeof recurringPatchSchema>) {
  return saveRecurringUpdate(actor, id, async (previous, tx) => {
    if (previous.active) throw new RecurringConflict("Aktivierte Vorlagen lassen sich nur in Haben ändern.");
    if (input.lines && hatKostenstellenwahl(previous.lines)) {
      throw new RecurringError("Die REST-API überträgt keine Kostenstellen. Bearbeite die Positionen dieser Vorlage in Haben.");
    }
    if (input.nextDate !== undefined || input.endDate !== undefined) {
      checkDates(input.nextDate ?? previous.nextDate, input.endDate === undefined ? previous.endDate : input.endDate);
    }
    const taxChanged = input.taxTreatment !== undefined || input.taxDetails !== undefined || input.exemptionReason !== undefined;
    const contactId = input.contactId?.toLowerCase();
    const neuerKunde = contactId !== undefined && contactId !== previous.contactId;
    // Mit dem Kunden wechseln seine Vorgaben für Bestellung und Vertrag (#688); eine genannte Referenz geht vor
    const vomKunden = neuerKunde ? { ...(await referenzenFuerNeuenKunden(previous, contactId, tx)), taxDetails: ohneEuKunde(previous.taxDetails) } : {};
    const patched = { ...previous, ...vomKunden, ...input };
    if (input.nextDate !== undefined || input.recurrence !== undefined || input.servicePeriod !== undefined) checkCalendar(patched);
    if (input.nextDate !== undefined || input.paymentTermDays !== undefined) checkDueDate(patched);
    return {
      ...input,
      ...(neuerKunde || REFERENZ_FELDER.some((feld) => input[feld] !== undefined) ? savedReferences(patched) : {}),
      ...(taxChanged || neuerKunde ? outgoingTaxColumns(patched) : {}),
      ...(input.priceMode !== undefined || input.taxTreatment !== undefined ? { priceMode: effectivePriceMode(patched) } : {}),
      ...(contactId !== undefined ? { contactId } : {}),
      // Der Ansprechpartner gehört zum bisherigen Kunden (#3465), ebenso die Antwort zum Privatkunden im EU-Ausland (#3656)
      ...(neuerKunde ? { contactPersonId: null } : {}),
    };
  });
}

type VorlagenAenderung = Partial<typeof schema.recurringInvoices.$inferInsert>;

async function saveRecurringUpdate(actor: string, id: string, changes: (previous: RecurringInvoice, tx: Tx) => VorlagenAenderung | Promise<VorlagenAenderung>) {
  return withActor(actor, async (tx) => {
    const [previous] = await tx.select().from(schema.recurringInvoices).where(eq(schema.recurringInvoices.id, id)).for("update");
    if (!previous) return null;
    const row = await changes(previous, tx);
    if (Object.keys(row).length === 0) return previous;
    // Nur ein neuer Kunde wird geprüft: ein Kontakt, der inzwischen kein Kunde mehr ist, bleibt an der Vorlage
    if (row.contactId !== undefined && row.contactId !== previous.contactId) await checkCustomer(tx, row.contactId);
    if (row.letterheadProfileId && row.letterheadProfileId !== previous.letterheadProfileId) await checkProfil(tx, row.letterheadProfileId);
    await checkAnsprechpartner(tx, row.contactId ?? previous.contactId, row.contactPersonId, previous.contactPersonId);
    if (row.lines) {
      await pruefeVorlagenKostenstellen(tx, row.lines, previous.lines);
      await checkPflichtfelder(tx, { ...previous, ...row, lines: row.lines });
    }
    // Unveränderter Termin: Ankertag behalten, sonst würde aus dem Monatsletzten nach dem Speichern am 30.11. der 30.
    // Nur bei Monaten: Wochenläufe schieben den Termin, nicht den Ankertag
    const nextDate = row.nextDate ?? previous.nextDate;
    const wasWeekly = recurrenceParts(previous.recurrence).weeks !== null;
    const switchesToMonthly = wasWeekly && row.recurrence !== undefined && recurrenceParts(row.recurrence).weeks === null;
    const resetAnchor = switchesToMonthly || (row.nextDate !== undefined && (wasWeekly || nextDate !== previous.nextDate));
    const anchorDay = resetAnchor ? Number(nextDate.slice(8, 10)) : previous.anchorDay;
    const [updated] = await tx
      .update(schema.recurringInvoices)
      .set({ ...row, anchorDay, updatedAt: new Date() })
      .where(eq(schema.recurringInvoices.id, id))
      .returning();
    return updated!;
  });
}

/** Felder einer Vorlage aus einem Umzug; Aktiv, Ablauf, Versand und Zahlungsart setzt importRecurringPaused. */
export type ImportedRecurring = Pick<
  RecurringInput,
  "name" | "contactId" | "paymentTermDays" | "intro" | "note" | "taxTreatment" | "priceMode" | "lines" | "nextDate" | "endDate" | "servicePeriod"
> & { recurrence: Recurrence; anchorDay: number };

const importedSchema = recurringInputSchema
  .pick({ name: true, contactId: true, paymentTermDays: true, intro: true, note: true, taxTreatment: true, priceMode: true, lines: true })
  .extend({
    servicePeriod: recurringInputSchema.shape.servicePeriod,
    recurrence: z.enum(RECURRENCE_KEYS, { error: "Intervall nicht unterstützt." }),
    nextDate: isoDate,
    endDate: isoDate.nullable(),
  });

/**
 * Vorlage aus einem Umzug (sevDesk, #472): kommt pausiert und als Entwurf an, damit Haben nichts erzeugt oder verschickt,
 * bevor jemand sie geprüft hat. Ein Enddatum vor dem nächsten Termin bleibt stehen (beendete Vorlage), der Ankertag kommt
 * vom Aufrufer (31 = Monatsende). Gibt die ID der neuen Vorlage zurück.
 */
export async function importRecurringPaused(tx: Tx, input: ImportedRecurring): Promise<string> {
  const row = importedSchema.parse(input);
  if (!Number.isInteger(input.anchorDay) || input.anchorDay < 1 || input.anchorDay > 31) throw new RecurringError("Ankertag ungültig.");
  await checkCustomer(tx, row.contactId);
  await pruefeVorlagenKostenstellen(tx, row.lines);
  const [created] = await tx
    .insert(schema.recurringInvoices)
    .values({
      ...row,
      exemptionReason: "",
      anchorDay: input.anchorDay,
      active: false,
      mode: "entwurf",
      sendByMail: false,
      paymentMethod: "ueberweisung",
    })
    .returning({ id: schema.recurringInvoices.id });
  return created!.id;
}

/** Löschen nur, solange keine Rechnung daraus entstanden ist; sonst deaktivieren */
export async function deleteRecurring(actor: string, id: string): Promise<boolean> {
  const unused = await withActor(actor, async (tx) => {
    // Der Fremdschlüssel sperrt dieselbe Zeile beim Anlegen einer Rechnung.
    const [previous] = await tx
      .select({ id: schema.recurringInvoices.id })
      .from(schema.recurringInvoices)
      .where(eq(schema.recurringInvoices.id, id))
      .for("update");
    if (!previous) return null;
    const m = schema.recurringInvoiceMerges;
    const [used] = await tx.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.recurringId, id)).limit(1);
    const [merged] = await tx.select({ id: m.id }).from(m).where(eq(m.recurringId, id)).limit(1);
    if (used || merged) throw new RecurringConflict("Aus der Vorlage sind schon Rechnungen entstanden. Deaktiviere sie stattdessen.");
    const files = await recurringAttachmentFiles(tx, id);
    await tx.delete(schema.recurringInvoices).where(eq(schema.recurringInvoices.id, id));
    return unusedFiles(tx, files);
  });
  if (!unused) return false;
  await removeFiles(unused);
  return true;
}
