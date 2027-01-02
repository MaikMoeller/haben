import { land } from "../../../lib/land.ts";
import { formatEuro, kalenderjahr, leistungsdatum, outgoingTaxIssues, type Versteuerung, mitRundung, taxesMitRundung } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { isUniqueViolation } from "../../errors.ts";
import { formatDate } from "../../../lib/format.ts";
import { openBooks } from "../buchhaltung/index.ts";
import { sellerIssues, versteuerungForYear, type Company } from "../stammdaten/index.ts";
import { assertForeignNumberingCurrent, raiseCounterForForeignNumber } from "./fremdnummer-kreis.ts";
import { referenzenDerDatei, weitereReferenzenDerDatei } from "./fremdrechnung-referenzen.ts";
import { assertOriginal, originalSatz } from "./fremdrechnung-original.ts";
import { leseFremdeERechnung } from "./fremdrechnung-zeichen.ts";
import { fremdNummerSchema, type NachDemBuchen } from "./fremdsystem.ts";
import { korrekturVorStartKonflikt } from "./fremdkorrektur-konflikt.ts";
import { behandlungDerKorrektur, korrekturVorStartProblem, rechnungDerKorrektur, type KorrekturBehandlung } from "./fremdkorrektur-pruefung.ts";
import { InvoiceError } from "./invoice-error.ts";
import { postInvoice } from "./invoice-replacement-posting.ts";
import { kleinunternehmerAmLeistungstag } from "./kleinunternehmer-leistung.ts";
import { rebuildInvoiceLines } from "./positionen-nachbilden.ts";
import { postForeignInvoice, createTakenOverInvoice, type TakenOverInvoice } from "./rechnung-uebernehmen.ts";
import { buchungsName } from "./sammelkontakt-empfaenger.ts";
import { versteuerungIssues } from "./versteuerung-pruefung.ts";

/*
 * Storno oder Rechnungskorrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben (#2911): Die Rechnung steht in
 * den alten Büchern (docs/wiso.md: keine alte Rechnung als neue Leistung anlegen), die Korrektur entsteht danach und gehört
 * nach Haben. Haben legt sie als festgeschriebene Korrektur ohne Original an (wie die Gutschrift aus dem Altprogramm, #472),
 * mit Nummer, PDF und XML aus dem Fremdsystem und der Minderung je Steuersatz aus der E-Rechnung, voll oder teilweise.
 *
 * Gebucht wird nur, wenn die Rechnung im alten Programm bezahlt ist: Dann zahlt der Kunde etwas zurück, und erst die
 * Rückzahlung mindert die Steuer, bei Soll wie bei Ist (UStAE 17.1 Abs. 2 Satz 3, korrekturVorStart in invoice-tax.ts).
 * Unbezahlt hebt die Korrektur die Forderung in den alten Büchern auf; Haben legt sie dann nur im Archiv ab und bucht keine
 * Forderung ohne Gegenstück (archiv/korrektur-vor-start.ts). Bei Soll mindert sie die Steuer trotzdem im Monat ihres Datums:
 * Die trägt man über „Werte von Hand ändern“ ein, das Formular nennt die Werte (Entscheidung im Issue).
 *
 * Die Steuer folgt der Rechnung, nicht dem Tag der Korrektur: § 19 UStG gilt weiter für eine Leistung aus der Zeit als
 * Kleinunternehmer (Abschn. 19.7 Abs. 3 UStAE, BMF-Schreiben vom 18.03.2025, wie bei #2014). Den Leistungstag nimmt Haben
 * aus dem Leistungszeitraum der E-Rechnung, sonst aus dem Datum der Rechnung (BT-26).
 */

export const korrekturVorStartSchema = z.object({
  contactId: z.uuid(),
  /** Nummer der Korrektur im Fremdsystem */
  number: fremdNummerSchema,
  issueDate: z.iso.date(),
  /** Im alten Programm bezahlt: Nur dann bucht Haben, sonst lehnt es ab (ablegen statt übernehmen) */
  bezahlt: z.literal(true),
});

export type KorrekturVorStartInput = z.input<typeof korrekturVorStartSchema>;

/** Wo der erste Tag in Haben herkommt (auswertungen/startInHaben); als Abhängigkeit, weil Auswertungen über den Rechnungen liegen */
export type StartInHaben = (q: Db | Tx) => Promise<string | null>;

/** Leistungstag der Rechnung in den alten Büchern: Ende des Leistungszeitraums der E-Rechnung, sonst ihr Datum (BT-26) */
function leistungDerRechnung(xml: IncomingInvoice, rechnungsdatum: string) {
  const serviceFrom = xml.serviceFrom ?? null;
  const serviceTo = xml.serviceTo ?? null;
  return { serviceFrom, serviceTo, leistungstag: leistungsdatum({ belegdatum: rechnungsdatum, leistungVon: serviceFrom, leistungBis: serviceTo }) };
}

/**
 * Versteuerung im Jahr der Leistung der alten Rechnung (UStAE 13.6): Ihr folgt die Minderung bei unbezahlter Rechnung, auch
 * nach einem Wechsel zwischen Soll und Ist (§ 17 UStG). Ohne Buchung in dem Jahr gilt die aktuelle Einstellung.
 */
export async function versteuerungDerRechnung(xml: IncomingInvoice, q: Db | Tx = db): Promise<Versteuerung | null> {
  const rechnung = rechnungDerKorrektur(xml);
  return rechnung ? versteuerungForYear(kalenderjahr(leistungDerRechnung(xml, rechnung.issueDate).leistungstag), q) : null;
}

/** Was Firmendaten und Steuer gegen die Übernahme sagen, etwa § 19 für eine Leistung nach dem Wechsel zur Regelbesteuerung */
async function steuerProbleme(company: Company, behandlung: KorrekturBehandlung, leistungstag: string, issueDate: string, q: Db | Tx): Promise<string[]> {
  return [
    ...sellerIssues(company, true).map((issue) => `Firmendaten: ${issue}`),
    ...(await versteuerungIssues(company, issueDate, q)),
    ...outgoingTaxIssues(behandlung, null, company.kleinunternehmer, land.inland, await kleinunternehmerAmLeistungstag(company, behandlung, leistungstag, q)),
  ];
}

/**
 * Vorschlag beim Einlesen: die Rechnung in den alten Büchern, der Start in Haben und was schon jetzt gegen die Übernahme
 * spricht, damit das Formular es vor dem Klick zeigt. null, wenn die E-Rechnung keine Rechnung nennt (BT-25).
 */
export async function korrekturVorStartVorschlag(xml: IncomingInvoice, company: Company, startInHaben: StartInHaben, q: Db | Tx = db) {
  const ref = xml.precedingInvoices?.[0];
  if (!ref) return null;
  const start = await startInHaben(q);
  const rechnung = rechnungDerKorrektur(xml);
  const behandlung = behandlungDerKorrektur(xml);
  const problem =
    korrekturVorStartProblem(xml, start) ??
    (rechnung ? await korrekturVorStartKonflikt(q, xml.number, rechnung.number) : null) ??
    (rechnung && behandlung
      ? (await steuerProbleme(company, behandlung, leistungDerRechnung(xml, rechnung.issueDate).leistungstag, xml.issueDate, q)).join(", ") || null
      : null);
  return {
    number: ref.number,
    issueDate: ref.issueDate ?? null,
    start,
    behandlung,
    /** Art der E-Rechnung (BT-3), für die Aufschrift des Knopfs */
    typeCode: xml.typeCode,
    gross: xml.gross + xml.rounding,
    /** Bei Soll und unbezahlt mindert die Korrektur im Monat ihres Datums; das Formular nennt die Werte zum Eintragen von Hand */
    versteuerung: (await versteuerungDerRechnung(xml, q)) ?? company.versteuerung,
    minderung: taxesMitRundung(steuerJeSatz(xml), xml.rounding)
      .filter((t) => behandlung === "regulaer" && t.rate > 0)
      .map((t) => ({ rate: t.rate, net: t.base, tax: t.tax })),
    problem,
  };
}

/** Die E-Rechnung; ohne lesbare lehnt Haben ab: Nur sie belegt Bezug (BT-25, BT-26), Steuerkategorie und Beträge */
export async function leseKorrekturVorStart(file: { bytes: Uint8Array; filename: string; mimeType: string }) {
  assertOriginal(file.bytes);
  const read = await leseFremdeERechnung(file).catch(() => null);
  if (!read)
    throw new InvoiceError(
      "Ein Storno oder eine Korrektur zu einer Rechnung vor dem Start übernimmt Haben nur aus einer E-Rechnung (ZUGFeRD im PDF oder XML-Datei).",
    );
  return read;
}

/** Prüft und stellt die Korrektur zusammen, ohne zu schreiben: fürs Übernehmen und für die Buchungsvorschau (#3743) */
export async function bereiteKorrekturVorStartVor(
  tx: Tx,
  input: z.output<typeof korrekturVorStartSchema>,
  read: Awaited<ReturnType<typeof leseKorrekturVorStart>>,
  datei: Uint8Array,
  startInHaben: StartInHaben,
) {
  const xml = read.invoice;
  const company = await openBooks(tx);
  const problem = korrekturVorStartProblem(xml, await startInHaben(tx), input);
  if (problem) throw new InvoiceError(problem);
  const rechnung = rechnungDerKorrektur(xml)!;
  const konflikt = await korrekturVorStartKonflikt(tx, input.number, rechnung.number);
  if (konflikt) throw new InvoiceError(konflikt);
  const behandlung = behandlungDerKorrektur(xml)!;
  const leistung = leistungDerRechnung(xml, rechnung.issueDate);
  const issues = await steuerProbleme(company, behandlung, leistung.leistungstag, input.issueDate, tx);
  if (issues.length > 0) throw new InvoiceError(`Noch nicht bereit: ${issues.join(", ")}.`);
  const [contact] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, input.contactId));
  if (!contact) throw new InvoiceError("Der Kunde fehlt.", { felder: ["contactId"] });
  const beleg: TakenOverInvoice = {
    company,
    contact,
    number: input.number,
    issueDate: input.issueDate,
    dueDate: input.issueDate,
    paymentTermDays: 0,
    serviceFrom: leistung.serviceFrom,
    serviceTo: leistung.serviceTo,
    serviceDate: leistung.leistungstag,
    taxTreatment: behandlung,
    note: `Korrektur der Rechnung ${rechnung.number} vom ${formatDate(rechnung.issueDate)} aus den alten Büchern, aus dem Fremdsystem übernommen; ${originalSatz(datei)}`,
    // Die Erstattung beim Zahlungsdienstleister nennt die Bestellung; der Verwendungszweck gehört zur Zahlung der Rechnung (#2554)
    referenzen: { ...weitereReferenzenDerDatei(xml), ...referenzenDerDatei(xml), paymentReference: "" },
    ...rebuild(xml, input.number),
    original: datei,
    xml: read.xml,
    origin: { externalSource: schema.FREMDSYSTEM, externalId: input.number },
    korrektur: { correctsId: null },
  };
  return { beleg, description: `Korrektur ${input.number} zu Rechnung ${rechnung.number} aus dem Fremdsystem · ${buchungsName(beleg)}` };
}

/** Übernimmt die Korrektur als festgeschriebenen Beleg und bucht sie */
export async function adoptKorrekturVorStartFile(
  actor: string,
  raw: KorrekturVorStartInput,
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  startInHaben: StartInHaben,
  danach?: NachDemBuchen,
): Promise<{ id: string }> {
  const input = korrekturVorStartSchema.parse(raw);
  const read = await leseKorrekturVorStart(file);
  try {
    return await postForeignInvoice(actor, file.bytes, async (tx) => {
      const { beleg, description } = await bereiteKorrekturVorStartVor(tx, input, read, file.bytes, startInHaben);
      // Vor dem ersten Schreiben: erst der Nummernkreis, dann die Hash-Kette (#2569)
      const numbering = await raiseCounterForForeignNumber(tx, input.number, input.issueDate);
      const korrektur = await createTakenOverInvoice(tx, beleg);
      await assertForeignNumberingCurrent(tx, numbering);
      await postInvoice(tx, korrektur, beleg.totals, beleg.company, undefined, description);
      await danach?.(tx, korrektur.id);
      return { id: korrektur.id };
    });
  } catch (error) {
    if (isUniqueViolation(error, "invoices_external_ref") || isUniqueViolation(error, "invoices_number_unique"))
      throw new InvoiceError(`Die Nummer ${input.number} gibt es in Haben schon.`);
    throw error;
  }
}

/** Netto und Steuer je Steuersatz der E-Rechnung, ohne leere Sätze */
function steuerJeSatz(xml: IncomingInvoice) {
  const sums = new Map<number, { rate: number; base: number; tax: number }>();
  for (const t of xml.taxes) {
    const sum = sums.get(t.rate) ?? { rate: t.rate, base: 0, tax: 0 };
    sums.set(t.rate, { rate: t.rate, base: sum.base + t.base, tax: sum.tax + t.tax });
  }
  return [...sums.values()].filter((t) => t.base !== 0 || t.tax !== 0);
}

/** Eine Position je Steuersatz, centgenau wie die E-Rechnung, dazu ihr Rundungsbetrag (BT-114); sonst stimmt die Minderung je Satz in der Voranmeldung nicht */
function rebuild(xml: IncomingInvoice, number: string) {
  const taxes = steuerJeSatz(xml).map((t) => ({ rate: t.rate, net: t.base, tax: t.tax }));
  const result = rebuildInvoiceLines(
    taxes,
    (rate, mehrere) => `Korrektur ${number}${mehrere ? ` (${rate / 100} %)` : ""}`,
    (totals) => totals.taxes.length === taxes.length && taxes.every((t) => totals.taxes.some((x) => x.rate === t.rate && x.base === t.net && x.tax === t.tax)),
  );
  if (!result.ok)
    throw new InvoiceError(
      `Die Steuer lässt sich nicht centgenau nachbilden (E-Rechnung ${formatEuro(taxes.reduce((n, t) => n + t.tax, 0))}, Haben ${formatEuro(result.netTax)}).`,
    );
  const { priceMode, totals, lines } = result;
  return mitRundung({ priceMode, totals, lines }, xml.rounding);
}
