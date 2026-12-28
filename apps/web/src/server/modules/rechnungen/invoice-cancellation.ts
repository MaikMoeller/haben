import { belegartWorte, discountedSelection, discountFromColumns, KORREKTUR_MIT_KAUTION, negateDiscount } from "@haben/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { prepareCostCenterCodes } from "../kostenstellen/index.ts";
import { melden } from "../webhooks/index.ts";
import { lockInvoice } from "./advance-vat.ts";
import { remainingLines } from "./correction-remainder.ts";
import { originalProblem, reductionProblem } from "./correction-checks.ts";
import type { CorrectionSelection, LineInput } from "./draft-schema.ts";
import { copyInvoiceAttachments } from "./attachments.ts";
import { insertDraft, lineInputOf } from "./invoice-drafts.ts";
import { InvoiceError } from "./invoice-error.ts";
import { finalizeDraft } from "./invoice-finalize.ts";
import { sameTaxRows, storeInvoiceTaxes } from "./invoice-taxes.ts";
import { getInvoice, type Invoice, type InvoiceLine } from "./invoices.ts";
import { circleContact, circleFor, countsPerCustomer, lockNumbering } from "./number-counter.ts";
import { referenceColumns } from "./order-references.ts";
import { lockQuotes, quotesTouching } from "./quote-billing.ts";
import { OHNE_UMSATZSTAND } from "./umsatzgrenze.ts";
import { invoiceWrittenOff } from "./zahlungsstand.ts";

/* Storno (sofort festgeschrieben) und Rechnungskorrektur (als Entwurf) einer festgeschriebenen Rechnung */

/** Erst nach der Sperre sind ein gleichzeitiges Storno und der aktuelle Rest zuverlässig sichtbar. */
async function finalOriginal(tx: Tx, id: string) {
  await lockInvoice(tx, id);
  const data = await getInvoice(id, tx);
  if (!data) throw new InvoiceError("Rechnung nicht gefunden.");
  const problem = await originalProblem(data.invoice, tx);
  if (problem) throw new InvoiceError(`${problem}.`);
  return data;
}

/**
 * Positionen mit umgekehrtem Vorzeichen; ein fester Positionsrabatt wechselt es mit. Beim Storno bleiben Abzüge markiert,
 * damit sie wie in der Schlussrechnung nicht zur Grundlage des Gesamtrabatts zählen.
 */
function negatedLines(lines: InvoiceLine[]): LineInput[] {
  return lines.map((line) => ({
    ...lineInputOf(line),
    unitPrice: -line.unitPrice,
    discount: negateDiscount(discountFromColumns(line.discountPercent, line.discountAmount)),
    ...(line.deductionOf ? { deductionOf: line.deductionOf } : {}),
  }));
}

/**
 * Ein Storno nimmt genau zurück, was auf dem stornierten Beleg steht: Steuerzeilen (auch in der Währung der Rechnung),
 * Summen und Zeilennetto negiert. Aus den negierten Positionen neu gerechnet wäre das bei der Rechnung dasselbe, bei einer
 * Korrektur nicht: Ihre Steuer folgt aus dem Gesamtstand (#2079) und weicht bis zu einem Cent von ihrem Netto × Satz ab.
 */
async function negateSealedAmounts(tx: Tx, stornoId: string, target: Invoice, targetLines: InvoiceLine[]): Promise<void> {
  const negate = (amount: number) => 0 - amount;
  const negated = (await tx.select().from(schema.invoiceTaxes).where(eq(schema.invoiceTaxes.invoiceId, target.id))).map((t) => ({
    rate: t.rate,
    base: negate(t.base),
    tax: negate(t.tax),
    originalBase: t.originalBase === null ? null : negate(t.originalBase),
    originalTax: t.originalTax === null ? null : negate(t.originalTax),
  }));
  const computed = await tx.select().from(schema.invoiceTaxes).where(eq(schema.invoiceTaxes.invoiceId, stornoId));
  // Meist schon gleich (Storno einer Rechnung): dann nichts neu schreiben, auch nicht ins Audit-Log
  if (!sameTaxRows(computed, negated)) await storeInvoiceTaxes(tx, stornoId, negated);
  const stornoLines = await tx.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, stornoId));
  for (const line of stornoLines) {
    const net = negate(targetLines.find((t) => t.position === line.position)!.net);
    if (line.net !== net) await tx.update(schema.invoiceLines).set({ net }).where(eq(schema.invoiceLines.id, line.id));
  }
  const totals = { net: negate(target.net), tax: negate(target.tax), gross: negate(target.gross) };
  const [storno] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, stornoId));
  if (storno!.net !== totals.net || storno!.tax !== totals.tax || storno!.gross !== totals.gross) {
    await tx.update(schema.invoices).set(totals).where(eq(schema.invoices.id, stornoId));
  }
}

/** Gesamtrabatt für Storno und Korrektur: wie in der Rechnung, ein fester Betrag mit umgekehrtem Vorzeichen */
const negatedDiscount = (invoice: Invoice) => negateDiscount(discountFromColumns(invoice.discountPercent, invoice.discountAmount));

/**
 * Was ein Storno der ganzen Rechnung ausschließt, auch beim Storno aus einem Fremdsystem (#1900). Ein Storno nimmt die
 * ganze Rechnung samt Umsatzsteuer zurück; eine Ausbuchung hat einen Teil davon schon gemindert (doppelt bei Soll) und wäre
 * im Storno als Erstattung offen, obwohl kein Geld geflossen ist. Ebenso eine Verrechnung mit einer Korrektur (#877): Sie
 * zählt als erledigt, ohne dass Geld geflossen ist, und stünde nach dem Storno als Erstattung an den Kunden und als
 * Forderung aus der Korrektur offen.
 */
export async function assertNichtAusgebucht(tx: Tx, ids: string[], documentType: Invoice["documentType"]): Promise<void> {
  const { wort } = belegartWorte(documentType);
  if ((await invoiceWrittenOff(ids, tx)).size > 0) {
    throw new InvoiceError(
      `Die ${wort} ist teilweise ausgebucht (Skonto oder Forderungsausfall). Hebe die Ausbuchung zuerst auf, dann lässt sie sich stornieren.`,
    );
  }
  const verrechnet = await tx.execute(sql`select 1 from invoice_settlements where invoice_id in ${ids} group by invoice_id having sum(amount) <> 0 limit 1`);
  if ([...verrechnet].length > 0) {
    throw new InvoiceError(`Die ${wort} ist mit einer Korrektur verrechnet. Hebe die Verrechnung zuerst auf, dann lässt sie sich stornieren.`);
  }
}

/**
 * Stornorechnung mit umgekehrten Vorzeichen, sofort festgeschrieben. Festgeschriebene Korrekturen der Rechnung
 * bekommen je ein eigenes Storno. Entwurf und Festschreiben in einer Transaktion:
 * Schlägt das Festschreiben fehl oder bricht der Server ab, bleibt kein Storno-Entwurf zurück.
 */
export async function cancelInvoice(actor: string, id: string, today: string): Promise<Invoice> {
  return withActor(actor, async (tx) => {
    // Sperren in derselben Reihenfolge wie beim Festschreiben: Angebote der Rechnung (lockQuotes), Rechnungszeilen, dann
    // Nummernkreis, dann (mit dem ersten Audit-Eintrag) die Hash-Kette. Sonst verklemmen sich ein Storno und eine
    // gleichzeitig festgeschriebene Korrektur derselben Rechnung (die erst das Original, dann den Kreis sperrt).
    await lockQuotes(tx, await quotesTouching(tx, [id]));
    // Original zuerst: Ein zweites Storno wartet hier und sieht danach das erste. Erst mit dem Entwurf (Fremdschlüssel
    // auf das Original) und dann sperren hieße, dass sich zwei gleichzeitige Stornos verklemmen.
    const { invoice, lines } = await finalOriginal(tx, id);
    // Festgeschriebene Korrekturen haben die Rechnung schon gemindert: jede bekommt ihr eigenes Storno. Je Beleg genau
    // negiert (negateSealedAmounts) hebt sich auch die Steuer auf den Cent auf. Neue Korrekturen warten auf die Sperre
    // des Originals oben.
    const corrections = await tx
      .select()
      .from(schema.invoices)
      .where(and(eq(schema.invoices.correctsId, id), eq(schema.invoices.kind, "korrektur"), eq(schema.invoices.status, "final")))
      .orderBy(asc(schema.invoices.issueDate), asc(schema.invoices.number));
    // Kreis vor dem Entwurf, der schon einen Audit-Eintrag schreibt (number-counter.ts): derselbe, den das Festschreiben
    // des Entwurfs nimmt — der Kreis nach heutiger Einstellung, beim Zähler je Kunde der des Kunden jedes stornierten
    // Belegs (#1426). Das PDF entsteht hier nach dem Entwurf, also mit gesperrter Kette; ein Storno ist selten, der eine
    // Entwurf in derselben Transaktion ist wichtiger.
    const circle = await circleFor(tx, "rechnung", today);
    const jeKunde = await countsPerCustomer(tx, "rechnung");
    for (const contactId of new Set([invoice, ...corrections].map((beleg) => beleg.contactId!))) {
      await lockNumbering(tx, "rechnung", circle, circleContact(jeKunde, contactId));
    }
    await assertNichtAusgebucht(tx, [id, ...corrections.map((c) => c.id)], invoice.documentType);
    // Alle Kostenstellen der Kette vor dem ersten Audit-Eintrag sperren, auch die später stornierten Korrekturen.
    const correctionLines = corrections.length
      ? await tx
          .select()
          .from(schema.invoiceLines)
          .where(
            inArray(
              schema.invoiceLines.invoiceId,
              corrections.map((c) => c.id),
            ),
          )
          .orderBy(asc(schema.invoiceLines.position))
      : [];
    await prepareCostCenterCodes(tx, [...lines, ...correctionLines]);
    const stornoOf = async (target: Invoice, targetLines: InvoiceLine[]) => {
      const draft = await insertDraft(
        tx,
        {
          contactId: target.contactId,
          issueDate: today,
          serviceFrom: target.serviceFrom,
          serviceTo: target.serviceTo,
          paymentTermDays: 0,
          format: target.format,
          note: "",
          propertyRetention: target.propertyRetention,
          groupedNumbering: target.groupedNumbering,
          // Storno und Korrektur beziehen sich auf dieselbe Bestellung und Lieferung wie die Rechnung (#389, #913)
          ...referenceColumns(target),
          deliveryAddress: target.deliveryAddress,
          taxTreatment: target.taxTreatment,
          exemptionReason: target.exemptionReason,
          taxDetails: target.taxDetails,
          priceMode: target.priceMode,
          language: target.language,
          lines: negatedLines(targetLines),
          discount: negatedDiscount(target),
        },
        { kind: "storno", correctsId: target.id },
      );
      await negateSealedAmounts(tx, draft.id, target, targetLines);
      return finalizeDraft(tx, draft.id, OHNE_UMSATZSTAND);
    };
    const storno = await stornoOf(invoice, lines);
    for (const correction of corrections)
      await stornoOf(
        correction,
        correctionLines.filter((line) => line.invoiceId === correction.id),
      );
    await melden(tx, "rechnung.storniert", id);
    return storno;
  });
}

/** Reihenfolge und Werte kommen aus dem Original. Auch ein übermittelter Abschlag ist keine wählbare Position. */
function correctionItems(invoice: Invoice, lines: InvoiceLine[], ids?: string[]) {
  const services = lines.filter((line) => !line.deductionOf);
  const items = negatedLines(services);
  const discount = negatedDiscount(invoice);
  if (!ids) return { lines: items, discount };
  const wanted = new Set(ids);
  const result = discountedSelection(items, discount, (i) => wanted.has(services[i]!.id));
  if (!result.lines.length || result.lines.length !== ids.length) throw new InvoiceError("Wähle gültige Positionen dieser Rechnung jeweils nur einmal aus.");
  return result;
}

/** Die Anhänge der Rechnung kommen mit (#2166). Die Auswahl wird beim Anlegen auf dem aktuellen Stand aufgelöst. */
export async function createCorrection(actor: string, id: string, today: string, selection?: CorrectionSelection): Promise<Invoice> {
  return withActor(actor, async (tx) => {
    const { invoice, lines } = await finalOriginal(tx, id);
    if (lines.some((line) => line.kaution)) throw new InvoiceError(`${KORREKTUR_MIT_KAUTION}.`);
    const items =
      selection?.kind === "rest" ? { lines: await remainingLines(invoice, tx), discount: null } : correctionItems(invoice, lines, selection?.lineIds);
    const draft = await insertDraft(
      tx,
      {
        contactId: invoice.contactId,
        issueDate: today,
        serviceFrom: invoice.serviceFrom,
        serviceTo: invoice.serviceTo,
        paymentTermDays: 0,
        format: invoice.format,
        note: "",
        propertyRetention: invoice.propertyRetention,
        groupedNumbering: invoice.groupedNumbering,
        // Die Anhänge kommen mit, ob sie ins XML gehen, auch
        attachmentsInEInvoice: invoice.attachmentsInEInvoice,
        ...referenceColumns(invoice),
        deliveryAddress: invoice.deliveryAddress,
        taxTreatment: invoice.taxTreatment,
        exemptionReason: invoice.exemptionReason,
        taxDetails: invoice.taxDetails,
        priceMode: invoice.priceMode,
        language: invoice.language,
        ...items,
      },
      { kind: "korrektur", correctsId: invoice.id },
    );
    if (selection?.kind === "rest") {
      const problem = await reductionProblem(draft, invoice, tx);
      if (problem) throw new InvoiceError(problem);
    }
    await copyInvoiceAttachments(tx, invoice.id, draft.id);
    return draft;
  });
}
