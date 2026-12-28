import {
  compactIban,
  documentOpen,
  formatDecimal,
  type GeltendeIban,
  geltendeIban,
  type IbanEntscheidung,
  isEwrIban,
  isValidIban,
  type KontaktBankverbindung,
  parseSkontoTerms,
  skontoOffer,
  type Cents,
  type SepaTransaction,
  type SkontoTerm,
} from "@haben/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { documentNotCancelled } from "../../db/document-cancelled.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { lockContacts } from "../stammdaten/index.ts";
import { BankError } from "./bank-error.ts";
import { auftraggeber, newId, schreibeUeberweisungsdatei } from "./sepa-datei.ts";
import { documentPayments } from "./settled-amounts.ts";
import { documentPayees, ibanDecisions, ibanQuellen, type DocumentPayee } from "./document-payees.ts";
import { documentsMitEntnahme } from "../umsatzsteuer/index.ts";
import { skontoMoeglich } from "./skonto-moeglich.ts";
import { belegKategorieSql } from "../../db/beleg-kategorie.ts";

export { auftraggeber, newId, schreibeUeberweisungsdatei };

/** Ein offener Beleg, der sich überweisen lässt, oder warum nicht */
export interface TransferCandidate {
  documentId: string;
  supplierName: string;
  invoiceNumber: string;
  documentDate: string | null;
  dueDate: string | null;
  /** Noch zu zahlen, positiv */
  open: Cents;
  iban: string | null;
  ibanSource: "kontakt" | "e-rechnung" | null;
  /** Empfänger der Überweisung: der Kontoinhaber der Bankverbindung (#915), sonst der Lieferant vom Beleg; die Bank vergleicht ihn mit der IBAN */
  empfaenger: string;
  /** BIC der Bankverbindung, wenn der Kontakt sie nennt */
  bic: string | null;
  /** Warum der Beleg nicht in die Datei kann: IBAN fehlt oder ist ungültig, Fremdwährung */
  problem: string | null;
  /** Hinweis, der die Überweisung nicht verhindert */
  warning: string | null;
  /** Die E-Rechnung nennt eine andere IBAN als der Kontakt, und am Beleg ist nicht entschieden, welche gilt (#410) */
  ibanDecisionNeeded: boolean;
  /** Das Problem behebt man im Kontakt des Lieferanten: IBAN fehlt oder ist dort ungültig (Link am Beleg, #1967) */
  problemImKontakt: boolean;
  /** Das Problem liegt am Konto selbst: Mit einer anderen Bankverbindung des Lieferanten kann es gehen (#915) */
  problemAmKonto: boolean;
  /** Aktive Bankverbindungen im Kontakt des Lieferanten, die bevorzugte zuerst (#915) */
  bankverbindungen: readonly KontaktBankverbindung[];
  /** Skonto aus der E-Rechnung, nur wenn es sich später als erhaltenes Skonto buchen lässt */
  skontoTerms: SkontoTerm[];
  /** Früher erzeugte Überweisungen für diesen Beleg */
  transfers: { createdAt: Date; executionDate: string; amount: Cents }[];
}

/** Dass am Beleg jemand entschieden hat, wohin das Geld geht */
function entscheidungsHinweis({ entschieden, entfallen, herkunft }: GeltendeIban & { iban: string }, konto: KontaktBankverbindung | undefined): string | null {
  if (!entschieden) return null;
  if (entfallen) return "Die am Beleg gewählte Bankverbindung gilt nicht mehr, es gilt die bevorzugte des Kontakts";
  return `Am Beleg entschieden: ${herkunft === "e-rechnung" ? "IBAN der E-Rechnung nur für diesen Beleg" : konto?.bezeichnung || "IBAN des Kontakts"}`;
}

/**
 * Konto des Lieferanten: Kontakt, sonst die E-Rechnung. Nennt die E-Rechnung eine IBAN, die der Kontakt nicht kennt, ist das
 * ein bekanntes Muster für Betrug (ausgetauschte Bankverbindung); dann gilt erst die am Beleg entschiedene (#410).
 */
function payeeAccount(
  payee: DocumentPayee | undefined,
  decisions: IbanEntscheidung[],
): Pick<TransferCandidate, "iban" | "ibanSource" | "problem" | "warning" | "ibanDecisionNeeded" | "problemImKontakt"> & { konto?: KontaktBankverbindung } {
  const quellen = ibanQuellen(payee);
  const geltend = geltendeIban(quellen, decisions);
  if (geltend.iban === null) {
    const problem = !geltend.offen
      ? "IBAN fehlt: im Kontakt des Lieferanten eintragen"
      : quellen.kontaktIban
        ? "Die E-Rechnung nennt eine andere IBAN als der Kontakt: am Beleg entscheiden, welche gilt"
        : "Die IBAN aus der E-Rechnung ist noch nicht bestätigt: am Beleg übernehmen";
    return { iban: null, ibanSource: null, problem, warning: null, ibanDecisionNeeded: geltend.offen === true, problemImKontakt: !geltend.offen };
  }
  const { iban, herkunft: ibanSource } = geltend;
  const problem = !isValidIban(iban)
    ? `IBAN ${iban} ist ungültig (${ibanSource === "kontakt" ? "Kontakt" : "E-Rechnung"})`
    : !isEwrIban(iban)
      ? `IBAN ${iban} liegt außerhalb des EWR: bitte direkt im Online-Banking überweisen`
      : null;
  const konto = ibanSource === "kontakt" ? payee?.bankverbindungen.find((b) => compactIban(b.iban) === iban) : undefined;
  return {
    iban,
    ibanSource,
    problem,
    warning: entscheidungsHinweis(geltend, konto),
    ibanDecisionNeeded: false,
    problemImKontakt: ibanSource === "kontakt" && !isValidIban(iban),
    ...(konto ? { konto } : {}),
  };
}

/** Offene Belege, die per Bank bezahlt werden, mit Konto des Lieferanten; älteste Fälligkeit zuerst. Mit ids nur diese Belege (GiroCode am Beleg, #1967) */
export async function transferCandidates(ids?: string[]): Promise<TransferCandidate[]> {
  const documents = await db
    .select({
      id: schema.documents.id,
      supplierName: schema.documents.supplierName,
      invoiceNumber: schema.documents.invoiceNumber,
      documentDate: schema.documents.documentDate,
      dueDate: schema.documents.dueDate,
      gross: schema.documents.gross,
      currency: schema.documents.currency,
      reverseCharge: schema.documents.reverseCharge,
      privateShare: schema.documents.privateShare,
      category: belegKategorieSql(schema.documents.id, schema.documents.category),
    })
    .from(schema.documents)
    .where(
      and(
        eq(schema.documents.status, "gebucht"),
        eq(schema.documents.payment, "bank"),
        documentNotCancelled(),
        ids ? inArray(schema.documents.id, ids) : undefined,
      ),
    );
  const found = documents.map((d) => d.id);
  const [paid, payees, transfers, decisions, entnahme] = await Promise.all([
    documentPayments(found),
    documentPayees(found),
    transfersByDocument(found),
    ibanDecisions(found),
    documentsMitEntnahme(found),
  ]);
  return documents
    .map((doc) => {
      const paidSoFar = paid.get(doc.id) ?? 0;
      const open = -documentOpen(doc.gross, paidSoFar);
      const payee = payees.get(doc.id);
      const { konto, ...account } = payeeAccount(payee, decisions.get(doc.id) ?? []);
      const problem =
        doc.currency !== "EUR"
          ? `Rechnung in ${doc.currency}: SEPA überweist nur Euro`
          : doc.supplierName.trim() === ""
            ? "Name des Lieferanten fehlt am Beleg"
            : account.problem;
      // Erhaltenes Skonto nur, wo writeOff es ausbuchen darf (skontoMoeglich, #1975), und nur auf einen noch ganz offenen Beleg
      const skontoAllowed =
        paidSoFar === 0 &&
        doc.documentDate !== null &&
        skontoMoeglich({
          reverseCharge: doc.reverseCharge,
          privateShare: doc.privateShare,
          entnahmezeile: entnahme.has(doc.id),
          category: doc.category,
        }).moeglich;
      return {
        documentId: doc.id,
        supplierName: doc.supplierName,
        invoiceNumber: doc.invoiceNumber,
        documentDate: doc.documentDate,
        dueDate: doc.dueDate,
        open,
        ...account,
        empfaenger: konto?.kontoinhaber || doc.supplierName,
        bic: konto?.bic || null,
        bankverbindungen: payee?.bankverbindungen ?? [],
        problem,
        // Nur wenn genau dieses Problem gemeldet ist; bei Fremdwährung hilft der Kontakt nicht
        problemImKontakt: account.problemImKontakt && problem === account.problem,
        problemAmKonto: account.iban !== null && account.problem !== null && problem === account.problem,
        skontoTerms: skontoAllowed && payee?.paymentTerms ? parseSkontoTerms(payee.paymentTerms) : [],
        transfers: transfers.get(doc.id) ?? [],
      };
    })
    .filter((c) => c.open > 0)
    .sort((a, b) => (a.dueDate ?? a.documentDate ?? "").localeCompare(b.dueDate ?? b.documentDate ?? ""));
}

async function transfersByDocument(ids: string[]): Promise<Map<string, TransferCandidate["transfers"]>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      documentId: schema.sepaTransferItems.documentId,
      createdAt: schema.sepaTransfers.createdAt,
      executionDate: schema.sepaTransfers.executionDate,
      amount: schema.sepaTransferItems.amount,
    })
    .from(schema.sepaTransferItems)
    .innerJoin(schema.sepaTransfers, eq(schema.sepaTransfers.id, schema.sepaTransferItems.transferId))
    .where(inArray(schema.sepaTransferItems.documentId, ids))
    .orderBy(desc(schema.sepaTransfers.createdAt));
  const map = new Map<string, TransferCandidate["transfers"]>();
  for (const { documentId, ...transfer } of rows) map.set(documentId, [...(map.get(documentId) ?? []), transfer]);
  return map;
}

export const sepaTransferSchema = z.object({
  bankAccountId: z.uuid(),
  executionDate: z.iso.date(),
  items: z
    .array(z.object({ documentId: z.uuid(), skonto: z.boolean().default(false) }))
    .min(1, "Keinen Beleg ausgewählt")
    .max(500)
    .refine((items) => new Set(items.map((i) => i.documentId)).size === items.length, "Ein Beleg ist doppelt ausgewählt"),
});

export type SepaTransferInput = z.infer<typeof sepaTransferSchema>;

/** Verwendungszweck: Rechnungsnummer des Lieferanten, sonst das Datum; mit Skonto der Abzug, damit der Lieferant ihn sieht */
function remittanceFor(c: TransferCandidate, skonto: { percent: number; amount: Cents } | null): string {
  const [year, month, day] = (c.documentDate ?? "").split("-");
  const reference = c.invoiceNumber.trim() || (c.documentDate ? `Rechnung vom ${day}.${month}.${year}` : "Rechnung");
  if (!skonto) return reference;
  const percent = (skonto.percent / 100).toFixed(2).replace(".", ",");
  return `${reference} abzgl. ${percent} Prozent Skonto ${formatDecimal(skonto.amount)} EUR`;
}

/** Betrag und Verwendungszweck einer Überweisung, für die SEPA-Datei wie für den GiroCode am Beleg (#1967) */
export function ueberweisung(c: TransferCandidate, skonto: { percent: number; amount: Cents } | null): { amount: Cents; remittance: string } {
  return { amount: c.open - (skonto?.amount ?? 0), remittance: remittanceFor(c, skonto) };
}

/**
 * Sperrt die Belege, dann ihre Kontakte (die Reihenfolge wie beim Storno) und prüft, dass jede Überweisung noch dorthin geht: Wer eine Bankverbindung deaktiviert oder
 * löscht, während die Datei entsteht, soll sich darauf verlassen können (#915).
 */
async function assertZieleGelten(tx: Tx, geplant: { documentId: string; supplierName: string; transaction: SepaTransaction }[]): Promise<void> {
  const { documents } = schema;
  const ids = geplant.map((p) => p.documentId);
  const belege = await tx
    .select({ lieferant: documents.supplierContactId })
    .from(documents)
    .where(inArray(documents.id, ids))
    .orderBy(documents.id)
    .for("share");
  await lockContacts(
    tx,
    belege.flatMap((b) => b.lieferant ?? []),
  );
  const [payees, decisions] = await Promise.all([documentPayees(ids, tx), ibanDecisions(ids, tx)]);
  const anders = geplant.find((p) => payeeAccount(payees.get(p.documentId), decisions.get(p.documentId) ?? []).iban !== p.transaction.creditor.iban);
  if (anders) throw new BankError(`${anders.supplierName}: Die Bankverbindung hat sich gerade geändert. Lade die Seite neu.`);
}

/**
 * Erzeugt die pain.001-Datei für die gewählten Belege und hält sie fest (sepa_transfers, sepa_transfer_items). Gebucht
 * wird nichts: Die Belege bleiben offen, bis der Bankabgleich die Abbuchung zuordnet; die EndToEndId hilft ihm dabei.
 */
export async function createSepaTransfer(actor: string, input: SepaTransferInput, now = new Date()): Promise<{ id: string; filename: string }> {
  const auftrag = await auftraggeber(input.bankAccountId, input.executionDate, now);
  const candidates = new Map((await transferCandidates()).map((c) => [c.documentId, c]));
  const problems: string[] = [];
  const planned = input.items.flatMap((item) => {
    const c = candidates.get(item.documentId);
    if (!c) {
      problems.push("Ein gewählter Beleg ist nicht mehr offen.");
      return [];
    }
    if (c.problem || !c.iban) {
      problems.push(`${c.supplierName || "Beleg"}: ${c.problem}`);
      return [];
    }
    const offer = item.skonto && c.documentDate ? skontoOffer(c.skontoTerms, c.documentDate, input.executionDate, c.open) : null;
    if (item.skonto && !offer) problems.push(`${c.supplierName || "Beleg"}: Skonto ist zum Ausführungsdatum nicht mehr möglich`);
    const skonto = offer ? { percent: offer.term.percent, amount: offer.amount } : null;
    const transaction: SepaTransaction = {
      endToEndId: newId(),
      creditor: { name: c.empfaenger, iban: c.iban, ...(c.bic ? { bic: c.bic } : {}) },
      ...ueberweisung(c, skonto),
    };
    return [{ documentId: c.documentId, supplierName: c.supplierName, skonto: skonto?.amount ?? 0, transaction }];
  });
  if (problems.length > 0) throw new BankError(problems.join(" "));

  return schreibeUeberweisungsdatei(
    actor,
    auftrag,
    planned.map((p) => p.transaction),
    now,
    (tx, transferId) =>
      tx.insert(schema.sepaTransferItems).values(
        planned.map((p) => ({
          transferId,
          documentId: p.documentId,
          endToEndId: p.transaction.endToEndId,
          amount: p.transaction.amount,
          skonto: p.skonto,
          creditorName: p.transaction.creditor.name,
          creditorIban: p.transaction.creditor.iban,
          remittance: p.transaction.remittance,
        })),
      ),
    (tx) => assertZieleGelten(tx, planned),
  );
}

/** Erzeugte Dateien, neueste zuerst */
export async function listSepaTransfers(limit = 50) {
  return db
    .select({
      id: schema.sepaTransfers.id,
      messageId: schema.sepaTransfers.messageId,
      executionDate: schema.sepaTransfers.executionDate,
      numberOfTransactions: schema.sepaTransfers.numberOfTransactions,
      controlSum: schema.sepaTransfers.controlSum,
      createdAt: schema.sepaTransfers.createdAt,
      accountName: schema.bankAccounts.name,
      /** Datei mit Lohnzahlungen (#2889) statt Belegen */
      lohn: sql<boolean>`exists (select 1 from ${schema.sepaPayslipItems} where ${schema.sepaPayslipItems.transferId} = ${schema.sepaTransfers.id})`,
    })
    .from(schema.sepaTransfers)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.sepaTransfers.bankAccountId))
    .orderBy(desc(schema.sepaTransfers.createdAt))
    .limit(limit);
}

/** Die Datei zum erneuten Herunterladen */
export async function sepaTransferFile(id: string): Promise<{ xml: string; filename: string } | null> {
  const [row] = await db
    .select({ xml: schema.sepaTransfers.xml, messageId: schema.sepaTransfers.messageId })
    .from(schema.sepaTransfers)
    .where(eq(schema.sepaTransfers.id, id));
  return row ? { xml: row.xml, filename: `${row.messageId}.xml` } : null;
}

/** Vermerk am Beleg: wann für ihn eine Überweisung erzeugt wurde */
export async function documentSepaTransfers(documentId: string) {
  return db
    .select({
      transferId: schema.sepaTransfers.id,
      createdAt: schema.sepaTransfers.createdAt,
      executionDate: schema.sepaTransfers.executionDate,
      amount: schema.sepaTransferItems.amount,
      skonto: schema.sepaTransferItems.skonto,
      endToEndId: schema.sepaTransferItems.endToEndId,
    })
    .from(schema.sepaTransferItems)
    .innerJoin(schema.sepaTransfers, eq(schema.sepaTransfers.id, schema.sepaTransferItems.transferId))
    .where(eq(schema.sepaTransferItems.documentId, documentId))
    .orderBy(desc(schema.sepaTransfers.createdAt));
}
