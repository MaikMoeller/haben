import {
  creditNoteHint,
  creditNotePossible,
  detectCreditNote,
  detectOwnInvoice,
  nameCore,
  ownInvoiceHint,
  type Cents,
  type OwnInvoiceInput,
  type OwnInvoiceVerdict,
  type StatedParties,
  type TextLine,
} from "@haben/core";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { invoiceDocumentTotals, nummerGleich } from "../rechnungen/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { ownCompanyOf } from "./own-invoice-facts.ts";

/*
 * Erkennung eigener Ausgangsrechnungen und erhaltener Gutschriften beim Beleg-Upload (Roadmap S4, #104; #2584): sammelt,
 * was über den Beleg bekannt ist (Parteien aus E-Rechnung oder KI, Textebene des PDFs, passende Rechnung in Haben), und
 * fragt die Regeln in @haben/core. Erkannt wird nur ein Hinweis; gebucht oder verworfen wird nichts.
 */

/**
 * Festgeschriebene Ausgangsrechnung mit dieser Nummer, Währung und diesem Bruttobetrag, sonst null. Verglichen wird in
 * der Währung der Rechnung, wie sie auf PDF und XML steht; der Beleg nennt die Beträge ebenso.
 */
export async function knownInvoiceNumber(invoiceNumber: string, gross: Cents, currency: string): Promise<string | null> {
  const number = invoiceNumber.trim();
  if (!number) return null;
  const [invoice] = await db
    .select({ id: schema.invoices.id, number: schema.invoices.number, currency: schema.invoices.currency })
    .from(schema.invoices)
    .where(and(nummerGleich(schema.invoices.number, [number]), eq(schema.invoices.status, "final"), invoiceNotWithdrawn(schema.invoices.id)))
    .orderBy(desc(eq(schema.invoices.number, number)))
    .limit(1);
  if (!invoice || invoice.currency !== currency.trim().toUpperCase()) return null;
  const totals = await invoiceDocumentTotals(invoice.id);
  return totals.gross === gross ? invoice.number : null;
}

export interface OwnInvoiceFacts {
  parties?: StatedParties;
  lines?: TextLine[] | null;
  invoiceNumber?: string;
  /** Bruttobetrag in der Währung des Belegs */
  gross?: Cents;
  currency?: string;
}

export async function detectOwnInvoiceFor(facts: OwnInvoiceFacts): Promise<OwnInvoiceVerdict> {
  const company = ownCompanyOf(await loadCompany());
  const input: OwnInvoiceInput = {
    parties: facts.parties,
    lines: facts.lines ?? undefined,
    knownInvoiceNumber:
      facts.invoiceNumber && facts.gross !== undefined && facts.currency ? await knownInvoiceNumber(facts.invoiceNumber, facts.gross, facts.currency) : null,
  };
  return detectOwnInvoice(input, company);
}

export interface CreditNoteFacts {
  lines?: TextLine[] | null;
  /** UNTDID 1001 der E-Rechnung; 389 ist die Gutschrift im Gutschriftverfahren */
  typeCode?: string | null;
  /** Storno oder Rechnungskorrektur (381/384) */
  isCreditNote?: boolean;
  /** Bezug auf eine vorausgehende Rechnung (BT-25) */
  correctsInvoice?: boolean;
  gross?: Cents;
  /** Aussteller (Lieferant laut Auslesung); bei der E-Rechnung der Käufer, denn er stellt die Gutschrift aus */
  issuerName?: string | null;
}

/** Erhaltene Gutschrift: Der Kunde hat sie ausgestellt, für uns ist sie die Ausgangsrechnung (§ 14 Abs. 2 Satz 5 UStG) */
export async function detectCreditNoteFor(facts: CreditNoteFacts): Promise<OwnInvoiceVerdict> {
  const company = ownCompanyOf(await loadCompany());
  const lines = facts.lines ?? undefined;
  const typeCode = facts.typeCode ?? null;
  return detectCreditNote(
    {
      lines,
      typeCode,
      isCreditNote: facts.isCreditNote ?? false,
      correctsInvoice: facts.correctsInvoice ?? false,
      gross: facts.gross ?? null,
      // Die Suche über alle Kontakte nur, wenn der Beleg überhaupt eine Gutschrift sein kann
      issuerIsContact: creditNotePossible({ lines, typeCode }) && (await contactNamed(facts.issuerName)),
    },
    company,
  );
}

/** Kontakt mit diesem Namen (ohne Rechtsform, Schreibweisen), sonst null */
export async function contactIdByName(name: string | null | undefined): Promise<string | null> {
  const issuer = nameCore(name ?? "");
  if (!issuer) return null;
  const rows = await db.select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts);
  return rows.find((row) => nameCore(row.name) === issuer)?.id ?? null;
}

/** Steht der Name (ohne Rechtsform, Schreibweisen) als Kontakt in Haben? */
async function contactNamed(name: string | null | undefined): Promise<boolean> {
  return (await contactIdByName(name)) !== null;
}

/** Was am Beleg gespeichert wird (Spalte extraction), damit sich der Hinweis später nachvollziehen lässt */
export function erkennungRecord(verdict: OwnInvoiceVerdict) {
  return {
    stufe: verdict.level,
    konfidenz: Math.round(verdict.confidence * 100) / 100,
    signale: verdict.signals.map((s) => ({ regel: s.rule, richtung: s.direction, konfidenz: s.confidence, grund: s.reason })),
  };
}

export { creditNoteHint, ownInvoiceHint };
export { partiesOfEInvoice, partiesOfExtraction } from "./own-invoice-facts.ts";

export interface BelegErkennungInput {
  lines?: TextLine[] | null;
  parties?: StatedParties;
  invoiceNumber?: string;
  /** Bruttobetrag aus den ausgelesenen Zeilen, für die eigene Rechnung */
  gross?: Cents;
  /** Für die Erkennung der Gutschrift: der gedruckte Gesamtbetrag, nicht der nach `istGutschrift` gedrehte */
  printedGross?: Cents;
  currency?: string;
  typeCode?: string | null;
  isCreditNote?: boolean;
  correctsInvoice?: boolean;
  issuerName?: string | null;
}

/** Eigene Rechnung und erhaltene Gutschrift in einem Aufruf; den Hinweis am Beleg wählt `belegHinweis` */
export async function detectBeleg(input: BelegErkennungInput): Promise<{ ownInvoice: OwnInvoiceVerdict; creditNote: OwnInvoiceVerdict }> {
  const ownInvoice = await detectOwnInvoiceFor(input);
  const creditNote = await detectCreditNoteFor({
    lines: input.lines ?? null,
    typeCode: input.typeCode ?? null,
    isCreditNote: input.isCreditNote ?? false,
    correctsInvoice: input.correctsInvoice ?? false,
    gross: input.printedGross ?? input.gross,
    issuerName: input.issuerName,
  });
  return { ownInvoice, creditNote };
}

/** Was am Beleg gespeichert wird und welcher Hinweis gilt: Die Gutschrift geht vor, sie trägt ebenso die eigenen Steuerdaten */
export function belegHinweis(
  ownInvoice: OwnInvoiceVerdict | null,
  creditNote: OwnInvoiceVerdict | null,
): { hint: string | null; record: Record<string, unknown> } {
  const gutschrift = creditNote ? creditNoteHint(creditNote) : null;
  const hint = gutschrift ?? (ownInvoice ? ownInvoiceHint(ownInvoice) : null);
  return {
    hint,
    record: gutschrift && creditNote ? { gutschrift: erkennungRecord(creditNote) } : hint && ownInvoice ? { eigeneRechnung: erkennungRecord(ownInvoice) } : {},
  };
}
