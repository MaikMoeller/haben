import { customerNumberProblem, DEFAULT_DELIVERY_NOTE_NUMBER_FORMAT, formatDocumentNumber, usesCustomerNumber, kalenderjahr } from "@haben/core";
import { desc, eq } from "drizzle-orm";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";

/** Ob das Nummernformat der Lieferscheine {KUNDENNR} enthält: Dann braucht jeder einen Kunden aus den Kontakten (#390) */
export async function deliveryNoteNumberNeedsCustomer(): Promise<boolean> {
  const [company] = await db.select({ format: schema.company.deliveryNoteNumberFormat }).from(schema.company).where(eq(schema.company.id, 1));
  return usesCustomerNumber(company?.format ?? DEFAULT_DELIVERY_NOTE_NUMBER_FORMAT);
}

/**
 * Nummer des Lieferscheins (#2479) im Format aus den Einstellungen (`company.delivery_note_number_format`), Zähler je Jahr
 * des Datums. Der Aufrufer hält die Sperre des Nummernkreises (finalizeDeliveryNote).
 */
export async function deliveryNoteNumber(tx: Tx, issueDate: string, customerNumber?: string) {
  const table = schema.deliveryNotes;
  const [company] = await tx.select({ format: schema.company.deliveryNoteNumberFormat }).from(schema.company).where(eq(schema.company.id, 1));
  const format = company?.format ?? DEFAULT_DELIVERY_NOTE_NUMBER_FORMAT;
  if (usesCustomerNumber(format)) {
    const problem = customerNumberProblem(customerNumber);
    if (problem) throw new UserError(problem);
  }
  const numberYear = kalenderjahr(issueDate);
  const [last] = await tx
    .select({ counter: table.numberCounter })
    .from(table)
    .where(eq(table.numberYear, numberYear))
    .orderBy(desc(table.numberCounter))
    .limit(1);
  const numberCounter = (last?.counter ?? 0) + 1;
  const number = formatDocumentNumber(format, issueDate, numberCounter, customerNumber);
  // Nach einem Wechsel des Formats kann eine Nummer schon vergeben sein; lieber eine klare Meldung als der Unique-Index
  const [taken] = await tx.select({ id: table.id }).from(table).where(eq(table.number, number)).limit(1);
  if (taken)
    throw new UserError(`Die Nummer ${number} ist schon vergeben. Bitte unter Einstellungen › Rechnungen das Nummernformat der Lieferscheine anpassen.`);
  return { number, numberYear, numberCounter };
}
