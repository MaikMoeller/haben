import { belegartWorte, formatEuro, kaeuferAnzeige, centImBeleg } from "@haben/core";
import { type IncomingInvoice, parseEInvoiceXml } from "@haben/dokumente";
import { and, eq, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { isUniqueViolation } from "../../errors.ts";
import { openBooks } from "../buchhaltung/index.ts";
import { prepareCostCenterCodes } from "../kostenstellen/index.ts";
import { lockInvoice } from "./advance-vat.ts";
import { aufgehobenProblem, originalProblem, reductionProblem } from "./correction-checks.ts";
import { aufhebungDurch, aufhebungProblem, hebeAuf, sperreKorrekturen, type Aufhebung } from "./fremdkorrektur-aufhebung.ts";
import { korrekturMismatch, korrekturZeilen, type KorrigierteRechnung } from "./fremdkorrektur-uebernommen-pruefung.ts";
import { assertForeignNumberingCurrent, raiseCounterForForeignNumber } from "./fremdnummer-kreis.ts";
import { cancelledForeignInvoice, taxesOf } from "./fremdstorno.ts";
import { hebtGanzAuf } from "./fremdstorno-pruefung.ts";
import { assertOriginal, originalSatz } from "./fremdrechnung-original.ts";
import { leseFremdeERechnung, sichtbareNummer } from "./fremdrechnung-zeichen.ts";
import { fremdNummerSchema, type NachDemBuchen } from "./fremdsystem.ts";
import { InvoiceError } from "./invoice-error.ts";
import { correctionBasis } from "./invoice-taxes.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { referenceColumns } from "./order-references.ts";
import { bookTakenOverInvoice, createTakenOverInvoice, postForeignInvoice, type TakenOverInvoice } from "./rechnung-uebernehmen.ts";
import { buchungsName } from "./sammelkontakt-empfaenger.ts";
import { versteuerungIssues } from "./versteuerung-pruefung.ts";

/*
 * Rechnungskorrektur aus dem Fremdsystem zu einer übernommenen Rechnung (#3108): Das Fremdsystem mindert die Rechnung
 * teilweise, etwa bei einer Teilretoure, und schickt eine E-Rechnung mit Bezug auf sie (BT-25). Haben legt eine
 * festgeschriebene Rechnungskorrektur an, mit Nummer, PDF und XML aus dem Fremdsystem, zum Datum der Datei, und bucht sie
 * wie eine eigene Korrektur (postInvoice). Hebt die Datei die Rechnung ganz auf, ist sie ein Storno (fremdstorno.ts).
 *
 * Es gelten die Grenzen der eigenen Korrektur (reductionProblem): nicht unter 0, höchstens bis auf einen ausgebuchten Teil.
 * Hebt sie zusammen mit früheren Korrekturen eine unbezahlte Rechnung auf, verrechnet Haben sie (fremdkorrektur-aufhebung.ts). Die Steuerbehandlung ist die der Rechnung, nicht die am Tag der
 * Korrektur (§ 17 Abs. 1 Satz 1, § 19 Abs. 1 UStG, Abschn. 19.7 Abs. 3 UStAE), die Steuer je Satz die aus dem Gesamtstand (#2079).
 *
 * Quellen: Änderung der Bemessungsgrundlage nach § 17 Abs. 1 UStG (im Zeitraum der Änderung, bei schon vereinnahmtem
 * Entgelt mit der Rückzahlung), vorausgegangene Rechnung BG-3 nach EN 16931, Aufbewahrung in der ausgestellten Form nach
 * § 14b UStG. https://www.gesetze-im-internet.de/ustg_1980/__17.html
 */

export const foreignCorrectionSchema = z.object({
  /** Die übernommene Rechnung, die die Korrektur mindert */
  invoiceId: z.uuid(),
  /** Nummer der Korrektur im Fremdsystem */
  number: fremdNummerSchema,
  issueDate: z.iso.date(),
});

export type ForeignCorrectionInput = z.input<typeof foreignCorrectionSchema>;

const korrigierte = async (q: Db | Tx, invoice: Invoice): Promise<KorrigierteRechnung> => ({
  number: sichtbareNummer(invoice.number!),
  issueDate: invoice.issueDate,
  documentType: invoice.documentType,
  taxTreatment: invoice.taxTreatment,
  rates: (await taxesOf(q, invoice.id)).map((t) => t.rate),
});

const brutto = (taxes: { base: number; tax: number }[]) => taxes.reduce((n, t) => n + t.base + t.tax, 0);

/**
 * Die Rundungsbeträge (BT-114), die in der Basis stecken (correctionBasis), je Satz: die der Rechnung und jeder
 * festgeschriebenen Korrektur. Nur eine E-Rechnung nennt einen; von Hand übernommene haben keine XML.
 */
async function centDerBasis(q: Db | Tx, originalId: string): Promise<Map<number, number>> {
  const i = schema.invoices;
  const belege = await q
    .select({ id: i.id, xml: i.xml })
    .from(i)
    .where(and(or(eq(i.id, originalId), and(eq(i.correctsId, originalId), eq(i.kind, "korrektur"))), eq(i.status, "final")));
  const summe = new Map<number, number>();
  for (const { id, xml } of belege) {
    if (!xml) continue;
    for (const [rate, cent] of centImBeleg(parseEInvoiceXml(xml).taxes, await taxesOf(q, id))) summe.set(rate, (summe.get(rate) ?? 0) + cent);
  }
  return summe;
}

/** Was gegen die Datei spricht: Prüfung der E-Rechnung, dann die Steuer aus dem Gesamtstand; oder null */
async function dateiProblem(q: Db | Tx, xml: IncomingInvoice, invoice: Invoice, input?: { number: string; issueDate: string }) {
  const problem = korrekturMismatch(xml, await korrigierte(q, invoice), input);
  if (problem) return { problem, zeilen: null };
  const basis = await correctionBasis(q, invoice.id);
  const cent = await centDerBasis(q, invoice.id);
  const zeilen = korrekturZeilen(xml, invoice.priceMode, basis.document, input?.number ?? xml.number, invoice.documentType, cent);
  return zeilen.ok ? { problem: null, zeilen, basis } : { problem: zeilen.problem, zeilen: null };
}

/**
 * Vorschlag beim Einlesen: die übernommene Rechnung, die die Datei teilweise mindert, ihr Stand vorher und danach, ob sie
 * damit aufgehoben ist (#4612) und was schon jetzt gegen die Übernahme spricht. Ob die Rechnung storniert oder ausgebucht ist, prüft erst die Übernahme unter Sperre.
 * null, wenn es keine solche Rechnung gibt oder die Datei sie ganz aufhebt (dann ein Storno).
 */
export async function correctionProposal(xml: IncomingInvoice, q: Db | Tx = db) {
  const invoice = await cancelledForeignInvoice(xml.precedingInvoices, q);
  if (!invoice || hebtGanzAuf(xml.taxes, await taxesOf(q, invoice.id), xml.rounding)) return null;
  const vorher = brutto((await correctionBasis(q, invoice.id)).document);
  const { problem } = await dateiProblem(q, xml, invoice);
  const gross = xml.gross + xml.rounding;
  const danach = vorher + gross;
  const neu = { number: xml.number, issueDate: xml.issueDate, net: xml.net + xml.rounding, gross };
  const aufhebung = problem ? null : await aufhebungDurch(invoice, neu, q);
  return {
    invoiceId: invoice.id,
    documentType: invoice.documentType,
    number: invoice.number!,
    issueDate: invoice.issueDate,
    gross: invoice.gross,
    contactName: kaeuferAnzeige(invoice.buyer) || null,
    /** Brutto der Rechnung mit ihren festgeschriebenen Korrekturen, vor und nach dieser */
    vorher,
    danach,
    hebtAuf: aufhebung !== null,
    problem: problem ? `Die E-Rechnung passt nicht: ${problem}.` : await standProblem(q, invoice, vorher, danach, aufhebung),
  };
}

/** Was der Stand der Rechnung vor dem Übernehmen schon gegen die Korrektur sagt: unter 0, oder nicht aufzuheben */
async function standProblem(q: Db | Tx, invoice: Invoice, vorher: number, danach: number, aufhebung: Aufhebung | null): Promise<string | null> {
  if (danach < 0) return `Die Korrektur mindert die ${belegartWorte(invoice.documentType).wort} unter 0 (Rest ${formatEuro(vorher)}).`;
  const problem = aufhebung ? aufhebungProblem(aufhebung) : danach === 0 ? await aufgehobenProblem(invoice, q) : null;
  return problem ? `${problem}.` : null;
}

/** Die übernommene Rechnung, mit `sperren` gesperrt, wenn sie sich korrigieren lässt; sonst der Grund als InvoiceError */
async function correctableOriginal(tx: Tx, id: string, issueDate: string, sperren: boolean) {
  if (sperren) {
    await lockInvoice(tx, id);
    await sperreKorrekturen(tx, id);
  }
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
  assertOriginal(file.bytes);
  const read = await leseFremdeERechnung(file).catch(() => null);
  if (!read) throw new InvoiceError("Eine Korrektur aus dem Fremdsystem übernimmt Haben nur aus einer E-Rechnung (ZUGFeRD im PDF oder XML-Datei).");
  return read;
}

/** Prüft und stellt die Korrektur zusammen, ohne zu schreiben: fürs Übernehmen und für die Buchungsvorschau (#3743, ohne `sperren`) */
export async function bereiteKorrekturVor(
  tx: Tx,
  input: z.output<typeof foreignCorrectionSchema>,
  read: Awaited<ReturnType<typeof leseKorrektur>>,
  datei: Uint8Array,
  sperren: boolean,
) {
  const company = await openBooks(tx);
  const { original, kostenstellen } = await correctableOriginal(tx, input.invoiceId, input.issueDate, sperren);
  const { wort } = belegartWorte(original.documentType);
  if (hebtGanzAuf(read.invoice.taxes, await taxesOf(tx, original.id), read.invoice.rounding))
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
    note: `Korrektur der ${wort} ${original.number} aus dem Fremdsystem übernommen; ${originalSatz(datei)}`,
    // Dieselben Referenzen wie die Rechnung, wie bei der Korrektur in Haben; der Verwendungszweck gehört zur Zahlung der Rechnung (#2554)
    referenzen: { ...referenceColumns(original), paymentReference: "" },
    priceMode,
    totals,
    lines: lines.map((line) => ({ ...line, ...kostenstellen })),
    original: datei,
    xml: read.xml,
    origin: { externalSource: schema.FREMDSYSTEM, externalId: input.number },
    korrektur: { correctsId: original.id, original },
  };
  const description = `Korrektur ${input.number} zu Rechnung ${original.number} aus dem Fremdsystem · ${buchungsName(beleg)}`;
  const aufhebung = await aufhebungDurch(original, { number: input.number, issueDate: input.issueDate, net: totals.net, gross: totals.gross }, tx);
  const zukunft = aufhebungProblem(aufhebung);
  if (zukunft) throw new InvoiceError(`${zukunft}.`);
  return { beleg, corrects: original, description, aufhebung };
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
      const { beleg, corrects, description, aufhebung } = await bereiteKorrekturVor(tx, input, read, file.bytes, true);
      // Nach der Sperre der Rechnung, vor dem ersten Schreiben: Nummernkreis, dann Hash-Kette (#2569)
      const numbering = await raiseCounterForForeignNumber(tx, input.number, input.issueDate);
      const korrektur = await createTakenOverInvoice(tx, beleg);
      // Dieselben Grenzen wie beim Festschreiben einer eigenen Korrektur, mit allen Korrekturen der Rechnung
      const grenze = await reductionProblem(korrektur, corrects, tx, undefined, aufhebung !== null);
      if (grenze) throw new InvoiceError(`${grenze}.`);
      await assertForeignNumberingCurrent(tx, numbering);
      await bookTakenOverInvoice(tx, korrektur, beleg.totals, beleg.company, corrects, description);
      if (aufhebung) await hebeAuf(tx, actor, corrects, korrektur.id, aufhebung);
      await danach?.(tx, korrektur.id);
      return { id: korrektur.id };
    });
  } catch (error) {
    if (isUniqueViolation(error, "invoices_external_ref") || isUniqueViolation(error, "invoices_number_unique"))
      throw new InvoiceError(`Die Nummer ${input.number} gibt es in Haben schon.`);
    throw error;
  }
}
