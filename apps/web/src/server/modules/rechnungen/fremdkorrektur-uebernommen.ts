import { belegartWorte, formatEuro } from "@haben/core";
import { readEInvoice, type IncomingInvoice } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { isUniqueViolation } from "../../errors.ts";
import { openBooks } from "../buchhaltung/index.ts";
import { prepareCostCenterCodes } from "../kostenstellen/index.ts";
import { lockInvoice } from "./advance-vat.ts";
import { aufgehobenProblem, originalProblem, reductionProblem } from "./correction-checks.ts";
import { korrekturMismatch, korrekturZeilen, type KorrigierteRechnung } from "./fremdkorrektur-uebernommen-pruefung.ts";
import { assertForeignNumberingCurrent, raiseCounterForForeignNumber } from "./fremdnummer-kreis.ts";
import { cancelledForeignInvoice, taxesOf } from "./fremdstorno.ts";
import { hebtGanzAuf } from "./fremdstorno-pruefung.ts";
import { fremdNummerSchema, looksLikePdf, type NachDemBuchen } from "./fremdsystem.ts";
import { InvoiceError } from "./invoice-error.ts";
import { correctionBasis } from "./invoice-taxes.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { referenceColumns } from "./order-references.ts";
import { bookTakenOverInvoice, createTakenOverInvoice, postForeignInvoice, type TakenOverInvoice } from "./rechnung-uebernehmen.ts";
import { versteuerungIssues } from "./versteuerung-pruefung.ts";

/*
 * Rechnungskorrektur aus dem Fremdsystem zu einer übernommenen Rechnung (#3108): Das Fremdsystem mindert die Rechnung
 * teilweise, etwa bei einer Teilretoure, und schickt eine E-Rechnung mit Bezug auf sie (BT-25). Haben legt eine
 * festgeschriebene Rechnungskorrektur an, mit Nummer, PDF und XML aus dem Fremdsystem, zum Datum der Datei, und bucht sie
 * wie eine eigene Korrektur (postInvoice). Hebt die Datei die Rechnung ganz auf, ist sie ein Storno (fremdstorno.ts).
 *
 * Es gelten die Grenzen der eigenen Korrektur (reductionProblem): nicht unter 0, eine unbezahlte Rechnung nicht ganz
 * aufheben, höchstens bis auf einen ausgebuchten Teil. Die Steuerbehandlung ist die der Rechnung, nicht die am Tag der
 * Korrektur (§ 17 Abs. 1 Satz 1, § 19 Abs. 1 UStG, Abschn. 19.7 Abs. 3 UStAE), die Steuer je Satz die aus dem Gesamtstand (#2079).
 *
 * Quellen: Änderung der Bemessungsgrundlage nach § 17 Abs. 1 UStG (im Zeitraum der Änderung, bei schon vereinnahmtem
 * Entgelt mit der Rückzahlung), vorausgegangene Rechnung BG-3 nach EN 16931, Aufbewahrung in der ausgestellten Form nach
 * § 14b UStG. https://www.gesetze-im-internet.de/ustg_1980/__17.html
 */

export const foreignCorrectionSchema = z.object({
  /** Die übernommene Rechnung, die die Korrektur mindert */
  invoiceId: z.uuid(),
  /** Nummer der Korrektur im Fremdsystem; sie bleibt unverändert */
  number: fremdNummerSchema,
  issueDate: z.iso.date(),
});

export type ForeignCorrectionInput = z.input<typeof foreignCorrectionSchema>;

const korrigierte = async (q: Db | Tx, invoice: Invoice): Promise<KorrigierteRechnung> => ({
  number: invoice.number!,
  issueDate: invoice.issueDate,
  documentType: invoice.documentType,
  taxTreatment: invoice.taxTreatment,
  rates: (await taxesOf(q, invoice.id)).map((t) => t.rate),
});

const brutto = (taxes: { base: number; tax: number }[]) => taxes.reduce((n, t) => n + t.base + t.tax, 0);

/** Was gegen die Datei spricht: Prüfung der E-Rechnung, dann die Steuer aus dem Gesamtstand; oder null */
async function dateiProblem(q: Db | Tx, xml: IncomingInvoice, invoice: Invoice, input?: { number: string; issueDate: string }) {
  const problem = korrekturMismatch(xml, await korrigierte(q, invoice), input);
  if (problem) return { problem, zeilen: null };
  const basis = await correctionBasis(q, invoice.id);
  const zeilen = korrekturZeilen(xml, invoice.priceMode, basis.document, input?.number ?? xml.number, invoice.documentType);
  return zeilen.ok ? { problem: null, zeilen, basis } : { problem: zeilen.problem, zeilen: null };
}

/**
 * Vorschlag beim Einlesen: die übernommene Rechnung, die die Datei teilweise mindert, ihr Stand vorher und danach und was
 * schon jetzt gegen die Übernahme spricht, auch dass die Korrekturen zusammen eine unbezahlte Rechnung aufheben (dieselbe
 * Meldung wie beim Festschreiben). Ob die Rechnung storniert oder ausgebucht ist, prüft erst die Übernahme unter Sperre.
 * null, wenn es keine solche Rechnung gibt oder die Datei sie ganz aufhebt (dann ein Storno).
 */
export async function correctionProposal(xml: IncomingInvoice, q: Db | Tx = db) {
  const invoice = await cancelledForeignInvoice(xml.precedingInvoices, q);
  if (!invoice || hebtGanzAuf(xml.taxes, await taxesOf(q, invoice.id))) return null;
  const vorher = brutto((await correctionBasis(q, invoice.id)).document);
  const { problem } = await dateiProblem(q, xml, invoice);
  const danach = vorher + xml.gross;
  return {
    invoiceId: invoice.id,
    documentType: invoice.documentType,
    number: invoice.number!,
    issueDate: invoice.issueDate,
    gross: invoice.gross,
    contactName: invoice.buyer?.name ?? null,
    /** Brutto der Rechnung mit ihren festgeschriebenen Korrekturen, vor und nach dieser */
    vorher,
    danach,
    problem: problem ? `Die E-Rechnung passt nicht: ${problem}.` : await standProblem(q, invoice, vorher, danach),
  };
}

/** Was der Stand der Rechnung vor dem Übernehmen schon gegen die Korrektur sagt: unter 0 oder ganz aufgehoben */
async function standProblem(q: Db | Tx, invoice: Invoice, vorher: number, danach: number): Promise<string | null> {
  if (danach < 0) return `Die Korrektur mindert die ${belegartWorte(invoice.documentType).wort} unter 0 (Rest ${formatEuro(vorher)}).`;
  const aufgehoben = danach === 0 ? await aufgehobenProblem(invoice, q) : null;
  return aufgehoben ? `${aufgehoben}.` : null;
}

/** Die übernommene Rechnung, mit `sperren` gesperrt, wenn sie sich korrigieren lässt; sonst der Grund als InvoiceError */
async function correctableOriginal(tx: Tx, id: string, issueDate: string, sperren: boolean) {
  if (sperren) await lockInvoice(tx, id);
  const data = await getInvoice(id, tx);
  const original = data?.invoice;
  if (!original || original.externalSource !== schema.FREMDSYSTEM || original.kind !== "rechnung" || original.status !== "final")
    throw new InvoiceError("Die Korrektur bezieht sich auf keine aus dem Fremdsystem übernommene Rechnung.");
  const problem = await originalProblem(original, tx);
  if (problem) throw new InvoiceError(`${problem}.`);
  if (issueDate < original.issueDate)
    throw new InvoiceError(`Die Korrektur ist älter als die ${belegartWorte(original.documentType).wort} ${original.number}.`);
  // Die Kostenstellen gelten beim Übernehmen für die ganze Rechnung, jede Position trägt dieselben (#3806)
  const { kost1Id = null, kost2Id = null } = data.lines[0] ?? {};
  return { original, kostenstellen: { kost1Id, kost2Id } };
}

/** Die E-Rechnung einer Korrektur; ohne lesbare lehnt Haben ab: Nur sie belegt Bezug (BT-25) und Beträge je Satz */
export async function leseKorrektur(file: { bytes: Uint8Array; filename: string; mimeType: string }) {
  if (!looksLikePdf(file.bytes)) throw new InvoiceError("Das Original muss ein PDF sein.");
  const read = await readEInvoice(file).catch(() => null);
  if (!read) throw new InvoiceError("Eine Korrektur aus dem Fremdsystem übernimmt Haben nur aus einer E-Rechnung (ZUGFeRD) im PDF.");
  return read;
}

/** Prüft und stellt die Korrektur zusammen, ohne zu schreiben: fürs Übernehmen und für die Buchungsvorschau (#3743, ohne `sperren`) */
export async function bereiteKorrekturVor(
  tx: Tx,
  input: z.output<typeof foreignCorrectionSchema>,
  read: Awaited<ReturnType<typeof leseKorrektur>>,
  pdf: Uint8Array,
  sperren: boolean,
) {
  const company = await openBooks(tx);
  const { original, kostenstellen } = await correctableOriginal(tx, input.invoiceId, input.issueDate, sperren);
  const { wort } = belegartWorte(original.documentType);
  if (hebtGanzAuf(read.invoice.taxes, await taxesOf(tx, original.id)))
    throw new InvoiceError(`Die Datei hebt die ${wort} ${original.number} ganz auf; übernimm sie als Storno.`);
  const geprueft = await dateiProblem(tx, read.invoice, original, input);
  if (!geprueft.zeilen) throw new InvoiceError(`Die E-Rechnung in der Datei passt nicht: ${geprueft.problem}.`);
  const issues = await versteuerungIssues(company, input.issueDate, tx);
  if (issues.length > 0) throw new InvoiceError(`Noch nicht bereit: ${issues.join(", ")}.`);
  const [contact] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, original.contactId!));
  if (!contact) throw new InvoiceError(`Der Kunde der ${wort} fehlt.`);
  // Die Korrektur erbt die Kostenstellen der Rechnung, auch archivierte
  // Nicht entfernen: sperrt sie vor dem ersten Audit-Eintrag, sonst Deadlock mit dem, der eine gerade ändert (#1978)
  if (sperren) await prepareCostCenterCodes(tx, [kostenstellen]);
  const { priceMode, totals, lines } = geprueft.zeilen;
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
    // Die Behandlung der Rechnung, nicht die von heute (Abschn. 19.7 Abs. 3 UStAE, wie beim Storno)
    taxTreatment: original.taxTreatment,
    exemptionReason: original.exemptionReason,
    taxDetails: original.taxDetails,
    note: `Korrektur der ${wort} ${original.number} aus dem Fremdsystem übernommen; das PDF ist das Original.`,
    // Dieselben Referenzen wie die Rechnung, wie bei der Korrektur in Haben; der Verwendungszweck gehört zur Zahlung der Rechnung (#2554)
    referenzen: { ...referenceColumns(original), paymentReference: "" },
    priceMode,
    totals,
    lines: lines.map((line) => ({ ...line, ...kostenstellen })),
    pdf,
    xml: read.xml,
    origin: { externalSource: schema.FREMDSYSTEM, externalId: input.number },
    korrektur: { correctsId: original.id, original },
  };
  const description = `Korrektur ${input.number} zu Rechnung ${original.number} aus dem Fremdsystem · ${contact.name}`;
  return { beleg, corrects: original, description };
}

/** Übernimmt die Korrektur als festgeschriebenen Beleg und bucht sie */
export async function adoptForeignCorrectionFile(
  actor: string,
  raw: ForeignCorrectionInput,
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  danach?: NachDemBuchen,
): Promise<{ id: string }> {
  const input = foreignCorrectionSchema.parse(raw);
  const read = await leseKorrektur(file);
  try {
    return await postForeignInvoice(actor, file.bytes, async (tx) => {
      const { beleg, corrects, description } = await bereiteKorrekturVor(tx, input, read, file.bytes, true);
      // Nach der Sperre der Rechnung, vor dem ersten Schreiben: Nummernkreis, dann Hash-Kette (#2569)
      const numbering = await raiseCounterForForeignNumber(tx, input.number, input.issueDate);
      const korrektur = await createTakenOverInvoice(tx, beleg);
      // Dieselben Grenzen wie beim Festschreiben einer eigenen Korrektur, mit allen Korrekturen der Rechnung
      const grenze = await reductionProblem(korrektur, corrects, tx);
      if (grenze) throw new InvoiceError(`${grenze}.`);
      await assertForeignNumberingCurrent(tx, numbering);
      await bookTakenOverInvoice(tx, korrektur, beleg.totals, beleg.company, corrects, description);
      await danach?.(tx, korrektur.id);
      return { id: korrektur.id };
    });
  } catch (error) {
    if (isUniqueViolation(error, "invoices_external_ref") || isUniqueViolation(error, "invoices_number_unique"))
      throw new InvoiceError(`Die Nummer ${input.number} gibt es in Haben schon.`);
    throw error;
  }
}
