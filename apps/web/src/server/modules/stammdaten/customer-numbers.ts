import { formatDocumentNumber, numberFormatError, parseDocumentNumber } from "@haben/core";
import { eq, isNotNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { today } from "../../today.ts";
import { loadCompany } from "./company.ts";

/*
 * Kundennummern automatisch beim Anlegen eines Kontakts ohne eigene Nummer. Anders als Rechnungsnummern müssen sie nicht
 * lückenlos sein; der Zähler läuft durch und überspringt Nummern, die ein Kontakt schon trägt (von Hand oder aus einem
 * Import). Die Sperre der Firmenzeile reiht gleichzeitiges Anlegen hintereinander.
 */

export class CustomerNumberError extends UserError {}

/** Format, Zähler und Vorschau; nur gelesen, ohne die Firmenzeile anzulegen (loadCompany schriebe Audit) */
export async function customerNumbering(): Promise<{ format: string; next: number; preview: string | null }> {
  const { company } = schema;
  const [row] = await db.select({ format: company.customerNumberFormat, next: company.customerNumberNext }).from(company).where(eq(company.id, 1));
  const { format, next } = row ?? { format: "", next: 1 };
  if (!format) return { format, next, preview: null };
  // Dieselbe Suche wie beim Anlegen, damit die Vorschau vergebene Nummern auch überspringt. Mit einer Abfrage für alle:
  // Vergibt ein anderes Programm die Nummern, bleibt der Zähler stehen und die Suche wird bei jedem Aufruf länger (#3689).
  const assigned = new Set(await assignedNumbers());
  return { format, next, preview: formatDocumentNumber(format, today(), await firstFree(format, next, (number) => assigned.has(number))) };
}

/** Kundennummern aller Kontakte, auch der archivierten */
async function assignedNumbers(): Promise<string[]> {
  const { contacts } = schema;
  const rows = await db.select({ number: contacts.kundennummer }).from(contacts).where(isNotNull(contacts.kundennummer));
  return rows.map((row) => row.number!);
}

/**
 * Kundennummer mit der höchsten laufenden Nummer unter denen, die zum Format passen, auch von Hand vergebene und die
 * archivierter Kontakte (#3689); null, wenn keine passt. Tragen zwei dieselbe laufende Nummer (Jahr im Format), die
 * alphabetisch letzte.
 */
export async function highestCustomerNumber(format: string): Promise<string | null> {
  if (!format) return null;
  const matching = (await assignedNumbers()).flatMap((number) => {
    const parsed = parseDocumentNumber(format, number, today());
    return parsed ? [{ number, counter: parsed.counter }] : [];
  });
  matching.sort((a, b) => b.counter - a.counter || b.number.localeCompare(a.number));
  return matching[0]?.number ?? null;
}

export async function saveCustomerNumbering(actor: string, input: { format: string; next: number }): Promise<void> {
  const format = input.format.trim();
  const problem = format ? numberFormatError(format, { requireYear: false }) : null;
  if (problem) throw new CustomerNumberError(`Format der Kundennummer: ${problem}`);
  if (!Number.isInteger(input.next) || input.next < 1) throw new CustomerNumberError("Die nächste Kundennummer muss mindestens 1 sein.");
  await loadCompany();
  await withActor(actor, (tx) =>
    tx.update(schema.company).set({ customerNumberFormat: format, customerNumberNext: input.next, updatedAt: new Date() }).where(eq(schema.company.id, 1)),
  );
}

/**
 * Kundennummer für einen neuen Kontakt in der laufenden Transaktion: die eigene, sonst die nächste freie; null = keine
 * automatische Vergabe. Sperrt die Firmenzeile auch bei eigener Nummer, sonst sähe eine gleichzeitige Vergabe die noch
 * nicht festgeschriebene Nummer nicht und vergäbe sie ein zweites Mal.
 */
export async function takeCustomerNumber(tx: Tx, own: string | null): Promise<string | null> {
  const [company] = await tx
    .select({ format: schema.company.customerNumberFormat, next: schema.company.customerNumberNext })
    .from(schema.company)
    .where(eq(schema.company.id, 1))
    .for("update");
  if (own) return own;
  if (!company?.format) return null;
  const counter = await firstFree(company.format, company.next, (number) => taken(tx, number));
  await tx
    .update(schema.company)
    .set({ customerNumberNext: counter + 1 })
    .where(eq(schema.company.id, 1));
  return formatDocumentNumber(company.format, today(), counter);
}

/** Erster Zähler ab `start`, dessen Nummer noch kein Kontakt trägt */
async function firstFree(format: string, start: number, isTaken: (number: string) => boolean | Promise<boolean>): Promise<number> {
  let counter = start;
  while (await isTaken(formatDocumentNumber(format, today(), counter))) counter++;
  return counter;
}

async function taken(q: Tx, number: string): Promise<boolean> {
  const [row] = await q.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.kundennummer, number)).limit(1);
  return Boolean(row);
}
