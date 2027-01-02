import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { type Db, db, schema, type Tx } from "../../db/index.ts";
import { originalSha256 } from "../../db/invoice-original.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { datumGesperrt, openBooks, postReversalOf } from "../buchhaltung/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { lockInvoice } from "./advance-vat.ts";
import { InvoiceError } from "./invoice-error.ts";
import type { Invoice } from "./invoices.ts";

/*
 * Übernahme einer Rechnung aus dem Fremdsystem zurücknehmen (#3969), wenn sie falsch erfasst ist, etwa beim falschen Kunden.
 * Die Rechnung selbst ist richtig und beim Kunden, deshalb keine Stornorechnung und keine neue Nummer: Haben bucht ihre
 * Buchungen am selben Tag zurück, mit Verweis auf die ursprünglichen (§ 146 Abs. 4 AO, GoBD Rz. 58 und 64), und hält die
 * Rücknahme in `invoice_withdrawals` fest. Die Rechnung bleibt gesperrt, versiegelt und lesbar, gilt aber nicht mehr, und
 * dieselbe Datei lässt sich mit derselben Nummer neu übernehmen.
 *
 * Ein gemeldeter Zeitraum sperrt nicht: War nur der Kunde falsch, stimmt die Voranmeldung nach der neuen Übernahme wieder;
 * war zu wenig Steuer gemeldet, ist sie danach zu berichtigen (§ 153 Abs. 1 AO). § 17 UStG greift nicht: Das Entgelt war immer
 * dasselbe, falsch war nur die Erfassung. Ein abgeschlossenes Jahr lehnt das Hauptbuch ab.
 * https://www.gesetze-im-internet.de/ao_1977/__146.html
 */

/** Was an der Rechnung hängt und die Rücknahme verhindert; aufgehobene Zahlungen heben sich auf und zählen nicht */
async function ausgleichProblem(q: Db | Tx, id: string): Promise<string | null> {
  const [row] = await q.execute<{
    bezahlt: boolean;
    verrechnet: boolean;
    ausgebucht: boolean;
    eingezogen: boolean;
    folgebeleg: boolean;
    raten: boolean;
  }>(sql`select
    exists (select 1 from allocations where invoice_id = ${id} group by invoice_id having sum(amount) <> 0)
      or exists (select 1 from cash_entries where invoice_id = ${id} group by invoice_id having sum(amount) <> 0) as bezahlt,
    exists (select 1 from invoice_settlements where invoice_id = ${id} group by invoice_id having sum(amount) <> 0) as verrechnet,
    exists (select 1 from write_offs where invoice_id = ${id} group by invoice_id having sum(amount) <> 0) as ausgebucht,
    exists (select 1 from sepa_direct_debit_items where invoice_id = ${id}) as eingezogen,
    exists (select 1 from installment_plans where invoice_id = ${id} and lifted_on is null) as raten,
    exists (select 1 from invoices where corrects_id = ${id} or replaces_invoice_id = ${id}) as folgebeleg`);
  if (row!.folgebeleg) return "Zur Rechnung gibt es schon ein Storno, eine Korrektur oder eine Ersatzrechnung.";
  if (row!.bezahlt) return "Der Rechnung ist eine Zahlung zugeordnet. Hebe erst die Zuordnung auf, dann nimmst du die Übernahme zurück.";
  if (row!.verrechnet) return "Die Rechnung ist verrechnet. Hebe erst die Verrechnung auf, dann nimmst du die Übernahme zurück.";
  if (row!.ausgebucht) return "Von der Rechnung ist ein Betrag ausgebucht. Hebe erst die Ausbuchung auf, dann nimmst du die Übernahme zurück.";
  if (row!.eingezogen) return "Die Rechnung steht in einer Lastschriftdatei.";
  if (row!.raten) return "Zur Rechnung ist eine Ratenzahlung vereinbart. Hebe sie erst auf, dann nimmst du die Übernahme zurück.";
  return null;
}

/** Eine zurückgenommene Rechnung ging an den falschen Kunden oder mit falschen Angaben; Haben verschickt sie nicht mehr */
export const UEBERNAHME_ZURUECKGENOMMEN = "Die Übernahme der Rechnung ist zurückgenommen.";

/** Wann und warum die Übernahme zurückgenommen wurde; null, solange sie gilt */
export async function ruecknahmeVon(id: string, q: Db | Tx = db) {
  const w = schema.invoiceWithdrawals;
  const [row] = await q.select({ am: w.createdAt, grund: w.reason }).from(w).where(eq(w.invoiceId, id));
  return row ?? null;
}

/**
 * Die Rechnung, als die dieselbe Datei seitdem neu übernommen ist; null, solange es keine gibt. Die Nummer zählt nicht: War sie
 * vertippt, trägt sie inzwischen vielleicht eine andere Rechnung.
 */
export async function neuUebernommen({ pdfSha256, xmlFileSha256 }: Pick<Invoice, "pdfSha256" | "xmlFileSha256">, q: Db | Tx = db) {
  const i = schema.invoices;
  const original = pdfSha256 ?? xmlFileSha256;
  if (!original) return null;
  const [neu] = await q
    .select({ id: i.id, number: i.number })
    .from(i)
    .where(and(eq(originalSha256, original), eq(i.status, "final"), eq(i.externalSource, schema.FREMDSYSTEM), invoiceNotWithdrawn(i.id)))
    .limit(1);
  return neu ?? null;
}

/** Was gegen die Rücknahme spricht; null = möglich */
export async function ruecknahmeProblem(
  invoice: Pick<Invoice, "id" | "status" | "kind" | "externalSource" | "lexofficeVoucherId">,
  q: Db | Tx = db,
): Promise<string | null> {
  if (invoice.status !== "final") return "Die Rechnung ist noch ein Entwurf.";
  if (invoice.lexofficeVoucherId) return "Die Rechnung ist beim Umzug als offener Posten übernommen; storniere oder korrigiere sie stattdessen.";
  if (invoice.externalSource !== schema.FREMDSYSTEM) return "Die Rechnung ist in Haben geschrieben; storniere sie stattdessen.";
  if (invoice.kind !== "rechnung") return "Zurücknehmen lässt sich nur die Übernahme einer Rechnung, nicht die eines Stornos oder einer Korrektur.";
  if (await ruecknahmeVon(invoice.id, q)) return "Die Übernahme ist bereits zurückgenommen.";
  return (await ausgleichProblem(q, invoice.id)) ?? jahrProblem(q, invoice.id);
}

/** Ein abgeschlossenes Jahr nimmt auch die Gegenbuchung nicht mehr an; gesagt wird es schon vor dem Dialog */
async function jahrProblem(q: Db | Tx, id: string): Promise<string | null> {
  const buecher = await loadCompany(q);
  for (const { date } of await geltendeBuchungen(q, id)) {
    const grund = await datumGesperrt(q, buecher, date, true);
    if (grund) return grund;
  }
  return null;
}

/** Buchungen der Rechnung, die noch gelten: auch Umbuchung der Umsatzsteuer und Erlösabgrenzung, ohne schon aufgehobene Paare */
const geltendeBuchungen = (tx: Db | Tx, id: string) => {
  const e = schema.journalEntries;
  return tx
    .select({ id: e.id, date: e.date })
    .from(e)
    .where(
      and(
        eq(e.sourceType, "invoice"),
        eq(e.sourceId, id),
        isNull(e.reversesId),
        sql`not exists (select 1 from journal_entries r where r.reverses_id = ${e.id})`,
      ),
    )
    .orderBy(asc(e.date), asc(e.createdAt), asc(e.id));
};

/** Nimmt die Übernahme zurück; jede Buchung der Rechnung wird an ihrem eigenen Tag aufgehoben */
export async function withdrawForeignInvoice(actor: string, id: string, reason = ""): Promise<void> {
  await withActor(actor, async (tx) => {
    // Dieselbe Sperre nehmen Zahlung, Ausbuchung, Storno und Korrektur
    const invoice = await lockInvoice(tx, id);
    if (!invoice) throw new InvoiceError("Rechnung nicht gefunden.");
    const problem = await ruecknahmeProblem(invoice, tx);
    if (problem) throw new InvoiceError(problem);
    const books = await openBooks(tx);
    for (const entry of await geltendeBuchungen(tx, id)) await postReversalOf(tx, books, entry.id);
    await tx.insert(schema.invoiceWithdrawals).values({ invoiceId: id, reason });
    // Die Datei wartet wieder unter „Zu übernehmen“, sonst gälte sie beim erneuten Hochladen als erledigt
    const o = schema.inboxOutgoing;
    await tx
      .update(o)
      .set({ status: "offen", invoiceId: null })
      .where(and(eq(o.invoiceId, id), eq(o.status, "uebernommen")));
  });
}
