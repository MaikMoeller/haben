import { belegartWorte, kaeuferAnzeige } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { cancellationMismatch, hebtGanzAuf } from "./fremdstorno-pruefung.ts";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { isUniqueViolation } from "../../errors.ts";
import { openBooks } from "../buchhaltung/index.ts";
import { prepareCostCenterCodes } from "../kostenstellen/index.ts";
import { lockInvoice } from "./advance-vat.ts";
import { originalProblem } from "./correction-checks.ts";
import { assertOriginal, originalSatz } from "./fremdrechnung-original.ts";
import { type Bezug, leseFremdeERechnung, nummerGleich, sichtbareNummer } from "./fremdrechnung-zeichen.ts";
import { fremdNummerSchema, type NachDemBuchen } from "./fremdsystem.ts";
import { assertNichtAusgebucht } from "./invoice-cancellation.ts";
import { InvoiceError } from "./invoice-error.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { referenceColumns } from "./order-references.ts";
import type { RebuiltInvoice } from "./positionen-nachbilden.ts";
import { assertForeignNumberingCurrent, raiseCounterForForeignNumber } from "./fremdnummer-kreis.ts";
import { bookTakenOverInvoice, postForeignInvoice, createTakenOverInvoice, type TakenOverInvoice } from "./rechnung-uebernehmen.ts";
import { buchungsName } from "./sammelkontakt-empfaenger.ts";
import { versteuerungIssues } from "./versteuerung-pruefung.ts";

/*
 * Storno einer aus dem Fremdsystem übernommenen Rechnung (#1900): Das Fremdsystem hat die Rechnung storniert und eine
 * E-Rechnung darüber verschickt, die sich mit BT-25 auf die Rechnung bezieht. Haben legt dazu ein festgeschriebenes Storno
 * an, mit Nummer, PDF und XML aus dem Fremdsystem, und bucht es wie ein Storno in Haben (postInvoice, zum Datum der
 * Gutschrift). Nur das volle Storno: Netto und Steuer je Satz heben die Rechnung genau auf; Teilbeträge übernimmt Haben
 * als Korrektur (#3108, fremdkorrektur-uebernommen.ts), Dateien ohne E-Rechnung nicht.
 *
 * Quellen: Berichtigung der Steuer bei Änderung der Bemessungsgrundlage nach § 17 Abs. 1 UStG (im Zeitraum der Änderung),
 * vorausgegangene Rechnung BG-3 (BT-25, BT-26) und Gutschrift UNTDID 1001 Code 381 nach EN 16931,
 * Aufbewahrung in der ausgestellten Form nach § 14b UStG. https://www.gesetze-im-internet.de/ustg_1980/__17.html
 */

export const foreignCancellationSchema = z.object({
  /** Die übernommene Rechnung, die das Storno aufhebt */
  invoiceId: z.uuid(),
  /** Nummer des Stornos im Fremdsystem */
  number: fremdNummerSchema,
  issueDate: z.iso.date(),
});

export type ForeignCancellationInput = z.input<typeof foreignCancellationSchema>;

/**
 * Die aus dem Fremdsystem übernommene Rechnung, auf die sich eine Gutschrift bezieht (BT-25), oder null, wenn keine oder
 * mehrere passen. Die Nummer allein genügt: Fremdsystem-Rechnungen sind je Nummer eindeutig (invoices_external_ref).
 */
export async function cancelledForeignInvoice(preceding: readonly Bezug[] | undefined, q: Db | Tx = db): Promise<Invoice | null> {
  const numbers = [...new Set((preceding ?? []).map((ref) => ref.number))];
  if (numbers.length === 0) return null;
  const found = await q
    .select()
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.externalSource, schema.FREMDSYSTEM),
        nummerGleich(schema.invoices.externalId, numbers),
        eq(schema.invoices.kind, "rechnung"),
        eq(schema.invoices.status, "final"),
        invoiceNotWithdrawn(schema.invoices.id),
      ),
    );
  // Vor #4418 konnten 2026-007 und dieselbe Nummer mit unsichtbarem Zeichen nebeneinander entstehen: Dann gilt je Bezug, was genau in der Datei steht
  const gemeint = (preceding ?? []).flatMap((ref) => {
    const gleich = found.filter(({ externalId }) => sichtbareNummer(externalId ?? "") === sichtbareNummer(ref.number));
    const genau = gleich.filter(({ externalId }) => externalId === (ref.gelieferteNummer ?? ref.number));
    return genau.length > 0 ? genau : gleich;
  });
  const [rechnung, ...weitere] = new Set(gemeint);
  return rechnung && weitere.length === 0 ? rechnung : null;
}

/** Steuer je Satz einer festgeschriebenen Rechnung */
export const taxesOf = (q: Db | Tx, id: string) =>
  q
    .select({ rate: schema.invoiceTaxes.rate, base: schema.invoiceTaxes.base, tax: schema.invoiceTaxes.tax })
    .from(schema.invoiceTaxes)
    .where(eq(schema.invoiceTaxes.invoiceId, id));

/**
 * Vorschlag beim Einlesen: die Rechnung, die die Gutschrift aufhebt, und was schon jetzt gegen die Übernahme spricht
 * (Beträge, BT-26), damit der Dialog es vor dem Klick zeigt. Ob die Rechnung storniert, korrigiert oder ausgebucht ist,
 * prüft erst die Übernahme unter Sperre.
 */
export async function cancellationProposal(xml: IncomingInvoice, q: Db | Tx = db) {
  const invoice = await cancelledForeignInvoice(xml.precedingInvoices, q);
  if (!invoice) return null;
  const taxes = await taxesOf(q, invoice.id);
  // Hebt die Datei die Rechnung nur teilweise auf, ist sie eine Korrektur (#3108, correctionProposal)
  if (!hebtGanzAuf(xml.taxes, taxes, xml.rounding)) return null;
  const problem = cancellationMismatch(
    xml,
    { number: sichtbareNummer(invoice.number!), issueDate: invoice.issueDate, documentType: invoice.documentType, taxes },
    { number: xml.number, issueDate: xml.issueDate },
  );
  return {
    invoiceId: invoice.id,
    documentType: invoice.documentType,
    number: invoice.number!,
    issueDate: invoice.issueDate,
    gross: invoice.gross,
    contactName: kaeuferAnzeige(invoice.buyer) || null,
    problem: problem && `Die E-Rechnung passt nicht: ${problem}.`,
  };
}

/** Die übernommene Rechnung, mit `sperren` gesperrt, wenn sie sich stornieren lässt; sonst der Grund als InvoiceError */
async function cancellableOriginal(tx: Tx, id: string, issueDate: string, sperren: boolean) {
  if (sperren) await lockInvoice(tx, id);
  const data = await getInvoice(id, tx);
  const original = data?.invoice;
  if (!data || !original || original.externalSource !== schema.FREMDSYSTEM || original.kind !== "rechnung" || original.status !== "final")
    throw new InvoiceError("Das Storno bezieht sich auf keine aus dem Fremdsystem übernommene Rechnung.");
  const { wort, mehrzahl } = belegartWorte(original.documentType);
  const problem = await originalProblem(original, tx);
  if (problem) throw new InvoiceError(`${problem}.`);
  const [correction] = await tx
    .select({ number: schema.invoices.number })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.correctsId, id), eq(schema.invoices.kind, "korrektur"), eq(schema.invoices.status, "final")))
    .limit(1);
  if (correction)
    throw new InvoiceError(
      `Die ${wort} ${original.number} hat eine Korrektur (${correction.number}). Ein Storno aus dem Fremdsystem übernimmt Haben nur für ${mehrzahl} ohne Korrektur.`,
    );
  await assertNichtAusgebucht(tx, [id], original.documentType);
  if (issueDate < original.issueDate) throw new InvoiceError(`Das Storno ist älter als die ${wort} ${original.number}.`);
  return { original, lines: data.lines, taxes: await taxesOf(tx, id) };
}

/** Die E-Rechnung eines Stornos; ohne lesbare lehnt Haben ab, die Angaben von Hand kommen später */
export async function leseStorno(file: { bytes: Uint8Array; filename: string; mimeType: string }) {
  assertOriginal(file.bytes);
  const read = await leseFremdeERechnung(file).catch(() => null);
  if (!read) throw new InvoiceError("Ein Storno aus dem Fremdsystem übernimmt Haben nur aus einer E-Rechnung (ZUGFeRD im PDF oder XML-Datei).");
  return read;
}

/** Prüft und stellt das Storno zusammen, ohne zu schreiben: fürs Übernehmen und für die Buchungsvorschau (#3743, ohne `sperren`) */
export async function bereiteStornoVor(
  tx: Tx,
  input: z.output<typeof foreignCancellationSchema>,
  read: Awaited<ReturnType<typeof leseStorno>>,
  datei: Uint8Array,
  sperren: boolean,
) {
  const company = await openBooks(tx);
  const { original, lines, taxes } = await cancellableOriginal(tx, input.invoiceId, input.issueDate, sperren);
  const problem = cancellationMismatch(
    read.invoice,
    { number: sichtbareNummer(original.number!), issueDate: original.issueDate, documentType: original.documentType, taxes },
    input,
  );
  if (problem) throw new InvoiceError(`Die E-Rechnung in der Datei passt nicht: ${problem}.`);
  const issues = await versteuerungIssues(company, input.issueDate, tx);
  if (issues.length > 0) throw new InvoiceError(`Noch nicht bereit: ${issues.join(", ")}.`);
  const [contact] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, original.contactId!));
  if (!contact) throw new InvoiceError(`Der Kunde der ${belegartWorte(original.documentType).wort} fehlt.`);
  // Das Storno erbt die Kostenstellen der Rechnung, auch archivierte (#3806)
  // Nicht entfernen: sperrt sie vor dem ersten Audit-Eintrag, sonst Deadlock mit dem, der eine gerade ändert (#1978)
  if (sperren) await prepareCostCenterCodes(tx, lines);

  const totals = {
    net: -original.net,
    tax: -original.tax,
    gross: -original.gross,
    taxes: taxes.map((t) => ({ rate: t.rate, base: -t.base, tax: -t.tax })).sort((a, b) => b.rate - a.rate),
  };
  const beleg: TakenOverInvoice = {
    company,
    contact,
    number: input.number,
    issueDate: input.issueDate,
    dueDate: input.issueDate,
    paymentTermDays: 0,
    serviceFrom: original.serviceFrom,
    serviceTo: original.serviceTo,
    serviceDate: original.serviceDate,
    taxTreatment: original.taxTreatment,
    exemptionReason: original.exemptionReason,
    taxDetails: original.taxDetails,
    note: `Storno der ${belegartWorte(original.documentType).wort} ${original.number} aus dem Fremdsystem übernommen; ${originalSatz(datei)}`,
    // Dieselben Referenzen wie die Rechnung, wie beim Storno in Haben (#389): Die Erstattung beim Zahlungsdienstleister
    // nennt die Bestellnummer. Der Verwendungszweck gehört zur Zahlung der Rechnung und wird nicht geerbt (#2554).
    referenzen: { ...referenceColumns(original), paymentReference: "" },
    priceMode: original.priceMode,
    totals,
    // Positionen der Rechnung mit umgekehrtem Vorzeichen, wie beim Storno in Haben (negatedLines)
    lines: lines.map((l) => ({
      position: l.position,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      unitPrice: -l.unitPrice,
      taxRate: l.taxRate,
      net: -l.net,
      kost1Id: l.kost1Id,
      kost2Id: l.kost2Id,
      ownAccountId: l.ownAccountId,
    })) as RebuiltInvoice["lines"],
    original: datei,
    xml: read.xml,
    origin: { externalSource: schema.FREMDSYSTEM, externalId: input.number },
    storno: original,
  };
  return { beleg, corrects: original, description: `Storno ${input.number} aus dem Fremdsystem · ${buchungsName(beleg)}` };
}

/** Übernimmt das Storno als festgeschriebenen Beleg und bucht es. Ohne lesbare E-Rechnung lehnt Haben ab: Nur sie belegt Bezug (BT-25) und Beträge. */
export async function adoptForeignCancellationFile(
  actor: string,
  raw: ForeignCancellationInput,
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  danach?: NachDemBuchen,
): Promise<{ id: string }> {
  const input = foreignCancellationSchema.parse(raw);
  const read = await leseStorno(file);
  try {
    return await postForeignInvoice(actor, file.bytes, async (tx) => {
      const { beleg, corrects, description } = await bereiteStornoVor(tx, input, read, file.bytes, true);
      // Nach der Sperre der Rechnung, vor dem ersten Schreiben: Nummernkreis, dann Hash-Kette (#2569)
      const numbering = await raiseCounterForForeignNumber(tx, input.number, input.issueDate);
      const storno = await createTakenOverInvoice(tx, beleg);
      await assertForeignNumberingCurrent(tx, numbering);
      await bookTakenOverInvoice(tx, storno, beleg.totals, beleg.company, corrects, description);
      await danach?.(tx, storno.id);
      return { id: storno.id };
    });
  } catch (error) {
    if (isUniqueViolation(error, "invoices_external_ref") || isUniqueViolation(error, "invoices_number_unique"))
      throw new InvoiceError(`Die Nummer ${input.number} gibt es in Haben schon.`);
    throw error;
  }
}
