import { DEFAULT_INVOICE_NUMBER_FORMAT, formatDocumentNumber, monthlyCounterCircle, parseDocumentNumber, kalenderjahr } from "@haben/core";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { lockNumbering, NumberSettingsChangedError } from "./number-counter.ts";

/*
 * Rechnungen aus dem Fremdsystem im eigenen Nummernkreis (#2569). Passt die Nummer einer übernommenen Rechnung zum
 * eigenen Format, rückt der Zähler ihres Kreises auf ihren Zähler vor, nur nach oben wie startRunning. Die nächste eigene
 * Rechnung bekommt so von selbst eine höhere Nummer; die übersprungenen Nummern sind eine zulässige Lücke, denn die
 * Nummer muss nur einmalig sein (UStAE 14.5 Abs. 10). Den Sprung hält der Audit-Trigger des Zählers fest, in derselben
 * Transaktion wie die Fremdrechnung. Eine Nummer, die nicht zum Format passt, liegt in keinem eigenen Kreis.
 *
 * Reihenfolge der Sperren wie beim Festschreiben (number-counter.ts): vor dem ersten Schreiben mit Audit-Eintrag
 * aufrufen, also nach dem Sperren der Rechnungszeilen und vor createTakenOverInvoice.
 */

/** Größter Wert der Spalte last (integer); auf ihm gäbe der Zähler keine nächste Nummer mehr her */
const MAX_COUNTER = 2_147_483_647;

/** Wie die Rechnungsnummern beim Übernehmen eingestellt waren */
export interface NumberingSettings {
  format: string;
  running: boolean;
  monthly: boolean;
  perCustomer: boolean;
}

async function numberingSettings(tx: Tx): Promise<NumberingSettings> {
  const { company } = schema;
  // Nur lesen: loadCompany legte die Firmenzeile mit Audit-Eintrag an; ohne Zeile gilt die Vorgabe
  const [row] = await tx
    .select({
      format: company.invoiceNumberFormat,
      running: company.invoiceCounterRunning,
      monthly: company.invoiceCounterMonthly,
      perCustomer: company.invoiceCounterPerCustomer,
    })
    .from(company)
    .where(eq(company.id, 1));
  return row ?? { format: DEFAULT_INVOICE_NUMBER_FORMAT, running: false, monthly: false, perCustomer: false };
}

/** Kreis und Zähler einer fremden Nummer nach den Einstellungen; null, wenn sie in keinem eigenen Kreis liegt */
async function foreignCircle(
  tx: Tx,
  settings: NumberingSettings,
  number: string,
  issueDate: string,
): Promise<{ year: number; contactId: string | null; counter: number } | null> {
  const parsed = parseDocumentNumber(settings.format, number, issueDate);
  // Eine laufende Nummer, die der eigene Zähler nie erreicht, liegt in keinem eigenen Kreis
  if (!parsed || parsed.counter >= MAX_COUNTER) return null;
  // Das Jahr aus der Nummer: Mit ihm bildete das eigene Format dieselbe Nummer, nicht mit dem Datum der Fremdrechnung
  const year = settings.monthly
    ? monthlyCircleFromNumber(settings.format, number, parsed.counter, parsed.customerNumber, parsed.year ?? kalenderjahr(issueDate))
    : settings.running
      ? 0
      : (parsed.year ?? kalenderjahr(issueDate));
  if (!settings.perCustomer) return { year, contactId: null, counter: parsed.counter };
  // Beim Zähler je Kunde gehört die Nummer dem Kontakt mit der Kundennummer aus {KUNDENNR}; sie ist über alle Kontakte
  // eindeutig (customerNumberConflict). Ohne solchen Kontakt gibt es den Kreis noch nicht; bekommt später ein Kontakt
  // diese Kundennummer, hält die Prüfung auf vergebene Nummern beim Festschreiben (documentNumber) eine gleiche Nummer auf.
  if (!parsed.customerNumber) return null;
  const [contact] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.kundennummer, parsed.customerNumber)).limit(1);
  return contact ? { year, contactId: contact.id, counter: parsed.counter } : null;
}

/** Kreis aus der Nummer ermitteln, denn das Rechnungsdatum kann in einem anderen Monat liegen. */
function monthlyCircleFromNumber(format: string, number: string, counter: number, customerNumber: string | null, year: number): number {
  const date = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}-01`).find(
    (candidate) => formatDocumentNumber(format, candidate, counter, customerNumber ?? undefined) === number,
  );
  if (date) return monthlyCounterCircle(date);
  throw new Error("Die Monatsnummer passt zu keinem Monat ihres Nummernformats.");
}

/** Hebt den Zähler des Kreises auf mindestens `counter`, unter der Sperre des Kreises; nie nach unten */
async function raiseCounter(tx: Tx, year: number, counter: number, contactId: string | null): Promise<void> {
  const table = schema.invoiceNumberCounters;
  await lockNumbering(tx, "rechnung", year, contactId);
  await tx
    .insert(table)
    .values({ year, last: counter, contactId })
    .onConflictDoUpdate({ target: [table.year, table.contactId], set: { last: sql`excluded.last` }, setWhere: sql`${table.last} < excluded.last` });
}

/**
 * Rückt den eigenen Zähler hinter die Nummer der Fremdrechnung, wenn sie im eigenen Kreis liegt. Gibt die Einstellungen
 * zurück, nach denen das geschah; assertForeignNumberingCurrent prüft sie nach dem Schreiben noch einmal.
 */
export async function raiseCounterForForeignNumber(tx: Tx, number: string, issueDate: string): Promise<NumberingSettings> {
  const settings = await numberingSettings(tx);
  const circle = await foreignCircle(tx, settings, number, issueDate);
  if (circle) await raiseCounter(tx, circle.year, circle.counter, circle.contactId);
  return settings;
}

/**
 * Nach dem Anlegen der Fremdrechnung, also unter der Sperre der Hash-Kette: Gelten die Einstellungen noch? Sonst hätte
 * ein gleichzeitiges Umschalten (Zähler je Kunde, durchlaufend) die Nummer nicht gesehen, und das Übernehmen rollt
 * zurück, wie das Festschreiben in assertNumberingCurrent.
 */
export async function assertForeignNumberingCurrent(tx: Tx, used: NumberingSettings): Promise<void> {
  const now = await numberingSettings(tx);
  if (now.format !== used.format || now.running !== used.running || now.monthly !== used.monthly || now.perCustomer !== used.perCustomer) {
    throw new NumberSettingsChangedError("Die Nummernkreise wurden gerade in den Einstellungen geändert. Bitte noch einmal übernehmen.");
  }
}

/**
 * Nachlauf beim Einschalten des Zählers je Kunde: Die Kundenkreise entstehen erst jetzt, also rückt jeder hinter die
 * schon übernommenen Fremdrechnungen, deren Nummer im neuen Format seine Kundennummer trägt. Nach seedCustomerCircles,
 * unter der Sperre der Hash-Kette, damit eine gerade übernommene Fremdrechnung mitzählt (assertForeignNumberingCurrent).
 */
export async function seedCustomerCirclesFromForeign(tx: Tx, format: string, running: boolean, monthly = false): Promise<void> {
  await tx.execute(sql`select haben_lock_audit_chain()`);
  const { invoices } = schema;
  const rows = await tx
    .select({ number: invoices.number, issueDate: invoices.issueDate })
    .from(invoices)
    .where(and(eq(invoices.status, "final"), eq(invoices.externalSource, schema.FREMDSYSTEM), isNotNull(invoices.number)));
  const settings = { format, running, monthly, perCustomer: true };
  for (const row of rows) {
    const circle = await foreignCircle(tx, settings, row.number!, row.issueDate);
    if (circle) await raiseCounter(tx, circle.year, circle.counter, circle.contactId);
  }
}
