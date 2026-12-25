import { randomBytes } from "node:crypto";
import {
  addDays,
  collectionDateFor,
  DIRECT_DEBITS_PER_FILE,
  invoiceOpen,
  pain008,
  type Cents,
  type SepaDirectDebitBatch,
  type SepaSequence,
} from "@haben/core";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { findMandates, lastCollections, loadCompany, type Mandate } from "../stammdaten/index.ts";
import { cancelledIds, invoicePayments } from "../rechnungen/index.ts";
import { BankError } from "./bank-error.ts";
import { invoicesWithPendingDirectDebit } from "./lastschrift-abgleich.ts";

/**
 * Lastschriften als pain.008-Sammeldatei aus fälligen Rechnungen mit Zahlungsart Lastschrift (#445). Gebucht wird beim
 * Erzeugen nichts: Die Rechnungen bleiben offen, bis der Bankabgleich die Sammelgutschrift zuordnet. Nach einer
 * Rücklastschrift steht die Rechnung wieder zur Wahl. Jede Lastschrift
 * steht in sepa_direct_debit_items und zählt für den Verfall des Mandats nach 36 Monaten (Rulebook Kap. 4.2: ab dem
 * letzten eingereichten Einzug).
 *
 * Eine Auswahl verteilt sich auf mehrere Dateien: je Verfahren eigene (die DK verbietet CORE und B2B in einer Nachricht)
 * und höchstens DIRECT_DEBITS_PER_FILE Lastschriften.
 *
 * Eingereicht wird frühestens 14 Kalendertage vor Fälligkeit (SDD Core Rulebook v1.2, Kap. 4.3.4); die Fälligkeit der
 * Lastschrift ist die der Rechnung, frühestens der zweite TARGET-Tag nach heute (collectionDateFor).
 */

/** Wie viele Kalendertage vor Fälligkeit eine Lastschrift höchstens eingereicht wird (Rulebook Kap. 4.3.4) */
const EARLIEST_DAYS = 14;

/** Rechnungen je Aufruf, gegen beliebig große Anfragen */
const MAX_PER_CALL = 10_000;

export interface DirectDebitCandidate {
  invoiceId: string;
  number: string;
  customerName: string;
  issueDate: string;
  dueDate: string;
  /** Fälligkeit der Lastschrift (ReqdColltnDt) */
  collectionDate: string;
  open: Cents;
  mandateId: string;
  mandateReference: string;
  scheme: "CORE" | "B2B";
  sequence: SepaSequence;
  /** Warum die Rechnung nicht in die Datei kann */
  problem: string | null;
}

const germanDate = (day: string) => day.split("-").reverse().join(".");

/** Erste Lastschrift aus Haben auf ein neues Mandat: FRST, sonst RCUR (FRST ist optional, EPC132-17 v5.1, Kap. 2.7) */
function sequenceFor(mandate: Mandate, collected: Set<string>): SepaSequence {
  return mandate.firstSequence === "FRST" && !collected.has(mandate.id) ? "FRST" : "RCUR";
}

const STATUS_TEXT = { abgelaufen: "abgelaufen", widerrufen: "widerrufen", "noch-nicht": "noch nicht unterschrieben" } as const;

function candidateProblem(mandate: Mandate | null, reference: string, collectionDate: string, dueDate: string, today: string): string | null {
  if (!mandate) return "Mandat nicht gefunden";
  if (mandate.status.art !== "gueltig") return `Mandat ${reference} ist am ${germanDate(collectionDate)} ${STATUS_TEXT[mandate.status.art]}`;
  const earliest = addDays(dueDate, -EARLIEST_DAYS);
  if (today < earliest) return `Erst ab ${germanDate(earliest)} einzureichen, 14 Tage vor Fälligkeit`;
  return null;
}

/** Offene Rechnungen mit Zahlungsart Lastschrift, die noch nicht eingereicht sind; früheste Fälligkeit zuerst */
export async function directDebitCandidates(today: string, q: Db | Tx = db): Promise<DirectDebitCandidate[]> {
  return (await candidatesWithMandates(today, q)).map((c) => c.candidate);
}

type Candidate = { candidate: DirectDebitCandidate; mandate: Mandate | null };

/** Mandate mit dem Status am jeweiligen Einzugstag, je Tag in einem Zug geladen */
async function mandatesByDay(rows: { mandateId: string; collectionDate: string }[], q: Db | Tx): Promise<Map<string, Map<string, Mandate>>> {
  const byDay = new Map<string, Set<string>>();
  for (const r of rows) byDay.set(r.collectionDate, (byDay.get(r.collectionDate) ?? new Set()).add(r.mandateId));
  const mandates = new Map<string, Map<string, Mandate>>();
  for (const [day, ids] of byDay) mandates.set(day, await findMandates([...ids], day, q));
  return mandates;
}

async function candidatesWithMandates(today: string, q: Db | Tx): Promise<Candidate[]> {
  const invoices = await q
    .select({
      id: schema.invoices.id,
      number: schema.invoices.number,
      kind: schema.invoices.kind,
      gross: schema.invoices.gross,
      issueDate: schema.invoices.issueDate,
      dueDate: schema.invoices.dueDate,
      buyer: schema.invoices.buyer,
      mandateId: schema.invoices.sepaMandateId,
      cancelled: sql<boolean>`${schema.invoices.id} in (${cancelledIds})`,
    })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.status, "final"), eq(schema.invoices.paymentMethod, "lastschrift")))
    // Die früheste Rechnung auf ein neues Mandat ist die Erstlastschrift
    .orderBy(asc(schema.invoices.dueDate), asc(schema.invoices.number));
  // Eingereicht und nicht zurückgegeben: nicht noch einmal einziehen (lastschrift-abgleich.ts)
  const pending = await invoicesWithPendingDirectDebit(q);
  const paid = await invoicePayments(
    invoices.map((i) => i.id),
    q,
  );
  const collected = new Set(
    (
      await lastCollections(
        invoices.flatMap((i) => (i.mandateId ? [i.mandateId] : [])),
        q,
      )
    ).keys(),
  );
  const due = invoices.flatMap((inv) => {
    const open = invoiceOpen({ status: "final", kind: inv.kind, gross: inv.gross, paid: paid.get(inv.id) ?? 0, cancelled: inv.cancelled });
    if (open <= 0 || !inv.mandateId || pending.has(inv.id)) return [];
    return [{ ...inv, open, mandateId: inv.mandateId, collectionDate: collectionDateFor(inv.dueDate, today) }];
  });
  const mandates = await mandatesByDay(due, q);
  const candidates: Candidate[] = [];
  for (const inv of due) {
    const { open, collectionDate } = inv;
    const mandate = mandates.get(collectionDate)!.get(inv.mandateId) ?? null;
    const reference = mandate?.reference ?? "";
    const sequence = mandate ? sequenceFor(mandate, collected) : "RCUR";
    // Weitere Rechnungen auf dasselbe neue Mandat in derselben Datei sind Folgelastschriften
    if (mandate) collected.add(mandate.id);
    const candidate: DirectDebitCandidate = {
      invoiceId: inv.id,
      number: inv.number!,
      customerName: inv.buyer?.name ?? "",
      issueDate: inv.issueDate,
      dueDate: inv.dueDate,
      collectionDate,
      open,
      mandateId: inv.mandateId,
      mandateReference: reference,
      scheme: mandate?.scheme ?? "CORE",
      sequence,
      problem: candidateProblem(mandate, reference, collectionDate, inv.dueDate, today),
    };
    candidates.push({ candidate, mandate });
  }
  return candidates.sort(({ candidate: a }, { candidate: b }) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number));
}

export const directDebitFileSchema = z.object({
  bankAccountId: z.uuid(),
  invoiceIds: z
    .array(z.uuid())
    .min(1, "Keine Rechnung ausgewählt")
    .max(MAX_PER_CALL, `Höchstens ${MAX_PER_CALL.toLocaleString("de-DE")} Rechnungen auf einmal`)
    .refine((ids) => new Set(ids).size === ids.length, "Eine Rechnung ist doppelt ausgewählt"),
});

export type DirectDebitFileInput = z.infer<typeof directDebitFileSchema>;

/** Kennung der Datei und der Lastschriften: HABEN- und 16 Hex-Ziffern, im Zeichensatz des Schemas und eindeutig */
const newId = () => `HABEN-${randomBytes(8).toString("hex").toUpperCase()}`;

const berlinTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

type Planned = { candidate: DirectDebitCandidate; mandate: Mandate; sequence: SepaSequence; endToEndId: string; remittance: string };

/**
 * Sequenz nach der Auswahl, nicht nach der ganzen Liste: Die früheste gewählte Lastschrift auf ein neues Mandat ist FRST,
 * auch wenn eine frühere Rechnung derselben Kunden nicht gewählt ist.
 */
async function withSequences(planned: Omit<Planned, "sequence">[], q: Tx): Promise<Planned[]> {
  const collected = new Set((await lastCollections([...new Set(planned.map((p) => p.mandate.id))], q)).keys());
  const ordered = [...planned].sort(
    (a, b) => a.candidate.collectionDate.localeCompare(b.candidate.collectionDate) || a.candidate.number.localeCompare(b.candidate.number),
  );
  return ordered.map((p) => {
    const sequence = sequenceFor(p.mandate, collected);
    collected.add(p.mandate.id);
    return { ...p, sequence };
  });
}

/** Je Fälligkeit, Verfahren und Sequenz ein Sammler */
function batchesOf(planned: Planned[], messageId: string): (SepaDirectDebitBatch & { items: Planned[] })[] {
  const groups = new Map<string, Planned[]>();
  for (const p of planned) {
    const key = `${p.candidate.collectionDate}|${p.candidate.scheme}|${p.sequence}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()].map((items, i) => ({
    paymentInfoId: `${messageId}-${i + 1}`,
    scheme: items[0]!.candidate.scheme,
    sequence: items[0]!.sequence,
    collectionDate: items[0]!.candidate.collectionDate,
    items,
    transactions: items.map((p) => ({
      endToEndId: p.endToEndId,
      amount: p.candidate.open,
      mandate: { reference: p.mandate.reference, signedOn: p.mandate.signedOn },
      debtor: { name: p.mandate.debtorName, iban: p.mandate.debtorIban, ...(p.mandate.debtorBic ? { bic: p.mandate.debtorBic } : {}) },
      remittance: p.remittance,
    })),
  }));
}

/** Auf Dateien verteilt: CORE und B2B getrennt, je höchstens DIRECT_DEBITS_PER_FILE, in der Reihenfolge der Auswahl */
function filesOf(planned: Planned[]): Planned[][] {
  return (["CORE", "B2B"] as const).flatMap((scheme) => {
    const items = planned.filter((p) => p.candidate.scheme === scheme);
    return Array.from({ length: Math.ceil(items.length / DIRECT_DEBITS_PER_FILE) }, (_, i) =>
      items.slice(i * DIRECT_DEBITS_PER_FILE, (i + 1) * DIRECT_DEBITS_PER_FILE),
    );
  });
}

type Creditor = { accountId: string; name: string; iban: string; bic: string | null; id: string };

/** Eine Datei samt ihren Lastschriften festhalten */
async function writeFile(tx: Tx, creditor: Creditor, planned: Planned[], now: Date): Promise<{ id: string; filename: string }> {
  const messageId = newId();
  const batches = batchesOf(planned, messageId);
  const result = pain008({
    messageId,
    createdAt: berlinTime.format(now).replace(" ", "T"),
    creditor: { name: creditor.name, iban: creditor.iban, ...(creditor.bic ? { bic: creditor.bic } : {}) },
    creditorId: creditor.id,
    batches,
  });
  if (!result.ok) throw new BankError(result.problems.join("; "));

  const [file] = await tx
    .insert(schema.sepaDirectDebits)
    .values({ bankAccountId: creditor.accountId, messageId, numberOfTransactions: result.numberOfTransactions, controlSum: result.controlSum, xml: result.xml })
    .returning({ id: schema.sepaDirectDebits.id });
  await tx.insert(schema.sepaDirectDebitItems).values(
    batches.flatMap((batch) =>
      batch.items.map((p) => ({
        directDebitId: file!.id,
        invoiceId: p.candidate.invoiceId,
        mandateId: p.mandate.id,
        paymentInfoId: batch.paymentInfoId,
        endToEndId: p.endToEndId,
        scheme: batch.scheme,
        sequence: batch.sequence,
        collectionDate: batch.collectionDate,
        amount: p.candidate.open,
        debtorName: p.mandate.debtorName,
        debtorIban: p.mandate.debtorIban,
        remittance: p.remittance,
      })),
    ),
  );
  return { id: file!.id, filename: `${messageId}.xml` };
}

/**
 * Erzeugt die pain.008-Dateien für die gewählten Rechnungen und hält sie fest (sepa_direct_debits,
 * sepa_direct_debit_items), alle oder keine
 */
export async function createDirectDebitFile(actor: string, input: DirectDebitFileInput, now = new Date()): Promise<{ id: string; filename: string }[]> {
  const today = berlinTime.format(now).slice(0, 10);
  const [account] = await db.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, input.bankAccountId));
  if (!account?.iban || account.purpose === "zahlungsdienstleister" || account.purpose === "kreditkarte")
    throw new BankError("Bitte ein Bankkonto mit IBAN als Gläubigerkonto wählen.");
  if (account.excludedAt) throw new BankError(`${account.name} ist ausgeschlossen und kann nicht Gläubigerkonto sein.`);
  if (account.closedOn) throw new BankError(`${account.name} ist stillgelegt und kann nicht Gläubigerkonto sein.`);
  const creditorIban = account.iban;
  const company = await loadCompany();
  if (!company.glaeubigerId) throw new BankError("Die Gläubiger-ID fehlt in den Firmendaten.");
  const creditorName = (company.kontoinhaber || company.name).trim();
  if (creditorName === "") throw new BankError("Der Firmenname fehlt in den Einstellungen; er steht als Gläubiger in der Datei.");

  return withActor(actor, async (tx) => {
    // Gleichzeitige Aufrufe nacheinander: sonst sehen beide dieselbe Rechnung als offen und ziehen sie doppelt ein
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.lastschriftdatei'))`);
    const candidates = new Map((await candidatesWithMandates(today, tx)).map((c) => [c.candidate.invoiceId, c]));
    const problems = new Set<string>();
    const chosen: Omit<Planned, "sequence">[] = [];
    for (const id of input.invoiceIds) {
      const found = candidates.get(id);
      if (!found) {
        problems.add("Eine gewählte Rechnung ist nicht mehr offen oder schon eingereicht.");
        continue;
      }
      const { candidate, mandate } = found;
      if (candidate.problem || !mandate) {
        problems.add(`${candidate.customerName}: ${candidate.problem}`);
        continue;
      }
      chosen.push({ candidate, mandate, endToEndId: newId(), remittance: `Rechnung ${candidate.number}` });
    }
    if (problems.size > 0) throw new BankError([...problems].join(" "));

    const creditor = {
      accountId: account.id,
      name: creditorName,
      iban: creditorIban,
      // BIC nur, wenn sie in den Firmendaten zu genau diesem Konto steht; sonst NOTPROVIDED
      bic: company.iban.replace(/\s+/g, "").toUpperCase() === creditorIban ? company.bic : null,
      id: company.glaeubigerId!,
    };
    const files: { id: string; filename: string }[] = [];
    for (const part of filesOf(await withSequences(chosen, tx))) files.push(await writeFile(tx, creditor, part, now));
    return files;
  });
}

/** Erzeugte Lastschriftdateien, neueste zuerst */
export async function listDirectDebitFiles(limit = 50) {
  return db
    .select({
      id: schema.sepaDirectDebits.id,
      messageId: schema.sepaDirectDebits.messageId,
      numberOfTransactions: schema.sepaDirectDebits.numberOfTransactions,
      controlSum: schema.sepaDirectDebits.controlSum,
      createdAt: schema.sepaDirectDebits.createdAt,
      accountName: schema.bankAccounts.name,
      collectionDate: sql<string>`(select min(collection_date) from sepa_direct_debit_items i where i.direct_debit_id = ${schema.sepaDirectDebits.id})`,
      // Eine Datei hat nur ein Verfahren
      scheme: sql<string>`(select min(scheme) from sepa_direct_debit_items i where i.direct_debit_id = ${schema.sepaDirectDebits.id})`,
    })
    .from(schema.sepaDirectDebits)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.sepaDirectDebits.bankAccountId))
    .orderBy(desc(schema.sepaDirectDebits.createdAt), asc(schema.sepaDirectDebits.messageId))
    .limit(limit);
}

/** Die Datei zum erneuten Herunterladen */
export async function directDebitFile(id: string): Promise<{ xml: string; filename: string } | null> {
  const [row] = await db
    .select({ xml: schema.sepaDirectDebits.xml, messageId: schema.sepaDirectDebits.messageId })
    .from(schema.sepaDirectDebits)
    .where(eq(schema.sepaDirectDebits.id, id));
  return row ? { xml: row.xml, filename: `${row.messageId}.xml` } : null;
}
