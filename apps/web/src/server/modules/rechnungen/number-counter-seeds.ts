import { formatDocumentNumber, kalenderjahr, monthlyCounterCircle, parseDocumentNumber } from "@haben/core";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { counterTable, lockNumbering, type NumberKind } from "./number-counter.ts";

const MAX_COUNTER = 2_147_483_647;

interface NumberedRecord {
  number: string | null;
  date: string;
  counter: number | null;
  contactId: string | null;
  customerNumber: string | null;
}

/** Bereits festgeschriebene Belege der Art; Auftragsbestätigungen und Lieferscheine sind immer festgeschrieben. */
async function finalizedNumbers(tx: Tx, kind: NumberKind): Promise<NumberedRecord[]> {
  const { contacts } = schema;
  const project = (rows: readonly { number: string | null; date: string; counter: number | null; contactId: string | null; customerNumber: string | null }[]) =>
    rows.map(({ number, date, counter, contactId, customerNumber }) => ({ number, date, counter, contactId, customerNumber }));
  if (kind === "rechnung") {
    const table = schema.invoices;
    return project(
      await tx
        .select({
          number: table.number,
          date: table.issueDate,
          counter: table.numberCounter,
          contactId: table.contactId,
          customerNumber: contacts.kundennummer,
        })
        .from(table)
        .leftJoin(contacts, eq(contacts.id, table.contactId))
        .where(eq(table.status, "final"))
        .orderBy(table.issueDate, table.contactId, table.numberCounter),
    );
  }
  if (kind === "angebot") {
    const table = schema.quotes;
    return project(
      await tx
        .select({
          number: table.number,
          date: table.issueDate,
          counter: table.numberCounter,
          contactId: table.contactId,
          customerNumber: contacts.kundennummer,
        })
        .from(table)
        .leftJoin(contacts, eq(contacts.id, table.contactId))
        .where(and(eq(table.status, "final"), isNotNull(table.numberCounter)))
        .orderBy(table.issueDate, table.contactId, table.numberCounter),
    );
  }
  if (kind === "auftragsbestaetigung") {
    const table = schema.orderConfirmations;
    return project(
      await tx
        .select({
          number: table.number,
          date: table.issueDate,
          counter: table.numberCounter,
          contactId: table.contactId,
          customerNumber: contacts.kundennummer,
        })
        .from(table)
        .leftJoin(contacts, eq(contacts.id, table.contactId))
        .orderBy(table.issueDate, table.contactId, table.numberCounter),
    );
  }
  const table = schema.deliveryNotes;
  return project(
    await tx
      .select({ number: table.number, date: table.issueDate, counter: table.numberCounter, contactId: table.contactId, customerNumber: contacts.kundennummer })
      .from(table)
      .leftJoin(contacts, eq(contacts.id, table.contactId))
      .orderBy(table.issueDate, table.contactId, table.numberCounter),
  );
}

/** Beim Einschalten eines Monatszählers passende alte Nummern des neuen Formats je Monat übernehmen. */
function monthlySeeds(documents: NumberedRecord[], format: string, perCustomer: boolean) {
  const result = new Map<string, { year: number; last: number; contactId: string | null }>();
  for (const document of documents) {
    if (document.number === null) continue;
    const parsed = parseDocumentNumber(format, document.number, document.date);
    if (!parsed) continue;
    const last = document.counter ?? parsed.counter;
    if (last >= MAX_COUNTER) continue;
    const calendarYear = parsed.year ?? kalenderjahr(document.date);
    const date = Array.from({ length: 12 }, (_, index) => `${calendarYear}-${String(index + 1).padStart(2, "0")}-01`).find(
      (candidate) => formatDocumentNumber(format, candidate, last, document.customerNumber ?? undefined) === document.number,
    );
    const year = monthlyCounterCircle(date ?? document.date);
    const contactId = perCustomer ? document.contactId : null;
    const key = `${year}:${contactId ?? ""}`;
    const month = result.get(key);
    if (!month || last > month.last) result.set(key, { year, last, contactId });
  }
  return [...result.values()].sort((a, b) => a.year - b.year || (a.contactId ?? "").localeCompare(b.contactId ?? ""));
}

/** Alle betroffenen Monatskreise vor der Audit-Kette sperren, auch wenn mehrere Belegarten gleichzeitig wechseln. */
export async function lockMonthlyCounterCircles(tx: Tx, kind: NumberKind, format: string, perCustomer: boolean): Promise<void> {
  for (const month of monthlySeeds(await finalizedNumbers(tx, kind), format, perCustomer)) {
    await lockNumbering(tx, kind, month.year, month.contactId);
  }
}

export async function startMonthlyCounter(tx: Tx, kind: NumberKind, format: string, perCustomer: boolean, circlesLocked = false): Promise<void> {
  // Dieselbe Reihenfolge wie beim Festschreiben: Nummernkreise zuerst, Audit-Kette danach. Erst die bekannten
  // Monatskreise sperren, dann die Belege unter der Audit-Sperre erneut lesen. So zählen auch Festschreibungen mit,
  // die vor der Audit-Sperre noch fertig werden; nach ihr kann kein Zähler mehr parallel geschrieben werden.
  if (!circlesLocked) await lockMonthlyCounterCircles(tx, kind, format, perCustomer);
  await tx.execute(sql`select haben_lock_audit_chain()`);
  const currentMonths = monthlySeeds(await finalizedNumbers(tx, kind), format, perCustomer);
  const counter = counterTable(kind);
  for (const month of currentMonths) {
    await tx
      .insert(counter)
      .values({ year: month.year, last: month.last, contactId: month.contactId })
      .onConflictDoUpdate({
        target: [counter.year, counter.contactId],
        set: { last: sql`excluded.last` },
        setWhere: sql`${counter.last} < excluded.last`,
      });
  }
}

/** Beim Wechsel von monatlich zu jährlich jeden Jahreskreis hinter seine bisherigen Nummern setzen. */
function yearlySeeds(documents: NumberedRecord[], perCustomer: boolean) {
  const result = new Map<string, { year: number; last: number; contactId: string | null }>();
  for (const document of documents) {
    if (document.counter === null) continue;
    const year = kalenderjahr(document.date);
    const contactId = perCustomer ? document.contactId : null;
    const key = `${year}:${contactId ?? ""}`;
    const latest = result.get(key);
    if (!latest || document.counter > latest.last) result.set(key, { year, last: document.counter, contactId });
  }
  return [...result.values()].sort((a, b) => a.year - b.year || (a.contactId ?? "").localeCompare(b.contactId ?? ""));
}

/** Bereits gesetzte Monatszähler (auch Fremdrechnungen ohne number_counter) in Jahreskreise übertragen. */
async function yearlySeedsFromMonthlyCounters(tx: Tx, kind: NumberKind, perCustomer: boolean) {
  const counter = counterTable(kind);
  const rows = await tx.select({ year: counter.year, last: counter.last, contactId: counter.contactId }).from(counter).where(gt(counter.year, 9999));
  const result = new Map<string, { year: number; last: number; contactId: string | null }>();
  for (const row of rows) {
    const year = Math.floor((row.year - 1) / 12);
    const contactId = perCustomer ? row.contactId : null;
    const key = `${year}:${contactId ?? ""}`;
    const existing = result.get(key);
    if (!existing || row.last > existing.last) result.set(key, { year, last: row.last, contactId });
  }
  return [...result.values()];
}

/** Alle betroffenen Jahreskreise vor der Audit-Kette sperren, auch wenn mehrere Belegarten gleichzeitig wechseln. */
export async function lockYearlyCounterCircles(tx: Tx, kind: NumberKind, perCustomer: boolean): Promise<void> {
  const seeds = [...yearlySeeds(await finalizedNumbers(tx, kind), perCustomer), ...(await yearlySeedsFromMonthlyCounters(tx, kind, perCustomer))];
  for (const year of seeds) await lockNumbering(tx, kind, year.year, year.contactId);
}

export async function seedYearlyCounters(tx: Tx, kind: NumberKind, perCustomer: boolean, circlesLocked = false): Promise<void> {
  // Wie beim monatlichen Einschalten erst die betroffenen Kreise, dann die Audit-Kette sperren. Unter der
  // Audit-Sperre erneut lesen, damit eine parallel zuvor abgeschlossene Festschreibung nicht verloren geht.
  if (!circlesLocked) await lockYearlyCounterCircles(tx, kind, perCustomer);
  await tx.execute(sql`select haben_lock_audit_chain()`);
  const currentYears = [...yearlySeeds(await finalizedNumbers(tx, kind), perCustomer), ...(await yearlySeedsFromMonthlyCounters(tx, kind, perCustomer))];
  const counter = counterTable(kind);
  for (const year of currentYears) {
    await tx
      .insert(counter)
      .values({ year: year.year, last: year.last, contactId: year.contactId })
      .onConflictDoUpdate({
        target: [counter.year, counter.contactId],
        set: { last: sql`excluded.last` },
        setWhere: sql`${counter.last} < excluded.last`,
      });
  }
}
