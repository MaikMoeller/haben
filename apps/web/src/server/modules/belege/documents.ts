import { userMessage } from "../../errors.ts";
import { abziehbarerAnteil, ACCOUNTS, periodRange, type VatPeriod, type OwnInvoiceVerdict } from "@haben/core";
import { readEInvoice } from "@haben/dokumente";
import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { deliverSoon } from "../ablage/index.ts";
import { firmaDesBelegs, loadCompany } from "../stammdaten/index.ts";
import type { BelegBuchenOptionen } from "./beleg-gesellschafter.ts";
import { isReadOnly, withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { amountsByRate, fieldsFromEInvoice } from "./e-rechnung-felder.ts";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";
import { describeExtractionError, extractDocument, extractionAvailable, type ExtractedFields } from "./extraction.ts";
import { KEIN_BELEG_HINWEIS } from "./extraction-schema.ts";
import { datumAusDateiname, ohneBelegdaten } from "./kein-beleg.ts";
import type { RequestGate } from "./extraction-limits.ts";
import {
  enqueue,
  failExtraction,
  isRunning,
  kick,
  requeueInterrupted,
  runDueRetries,
  setExtractionFailed,
  startRetries,
  SYSTEM_ACTOR,
} from "./extraction-queue.ts";
import { loadFile, sniff } from "../../storage.ts";
import { belegDateiname, documentFileProblem } from "./belegdatei.ts";
import { belegHinweis, detectBeleg, partiesOfEInvoice, partiesOfExtraction } from "./own-invoice.ts";
import { pdfTextLines, pdfTextMitSeitenzahl } from "./pdf-text.ts";
import { ocrTextZuDatei, textebeneNachUpload } from "../textebene/index.ts";
import { mitPositionsvorschlag, vorschlaege } from "./vorschlaege.ts";
import { euroAmounts } from "./belegbetraege.ts";
import { totalsOf } from "./belegbuchung.ts";
import { confirmationOnSave } from "./average-rate-confirmation-save.ts";
import { ladeVorgabe, schreibePositionenMitVorgabe } from "./kostenstellen-vorgabe.ts";
import { loadPositionen } from "./positionen.ts";
import { resolveRate } from "./kurs.ts";
import { hinweiseAmBeleg } from "./steuersatz-lesen.ts";
import { auslesungMitHerkunft, istERechnung, merkeERechnung } from "./auslesung-merker.ts";
import { DocumentError } from "./document-error.ts";
import { belegBetrag, type DocumentInput, gueltigesBezahltAm } from "./beleg-schema.ts";
import { auslesungFuerGirocode, girocodeAus, merkeGirocode } from "./girocode-vorschlag.ts";
import { applyBelegHinweis } from "./own-invoice-hint.ts";
import { insertDocument, type UploadOptions, type UploadResult } from "./beleg-anlegen.ts";
import { updateDocumentIn } from "./beleg-speichern.ts";
import { bookDocumentIn } from "./beleg-buchen.ts";
import { VORLAGE_NEU_AUSLESEN_TEXT, vorlagegrundlageInTx, vorlagegrundlageLautKi } from "./vorlagegrundlage.ts";

export type Document = typeof schema.documents.$inferSelect;
export type DocumentAmount = typeof schema.documentAmounts.$inferSelect;

/** Übernimmt ausgelesene Felder, solange der Beleg noch nicht gebucht ist. */
async function applyFields(
  actor: string,
  id: string,
  ausgelesen: ExtractedFields,
  extractedBy: "zugferd" | "xrechnung" | "ki",
  raw: Record<string, unknown>,
  categoryKnown: boolean,
  ownInvoice: OwnInvoiceVerdict | null = null,
  creditNote: OwnInvoiceVerdict | null = null,
) {
  // Erhaltene Gutschrift geht vor: keine Ausgabe vorschlagen, sie trägt ebenso die eigenen Steuerdaten
  const { hint, record } = belegHinweis(ownInvoice, creditNote);
  // Laut KI gar kein Beleg (#2353), außer es ist die eigene Ausgangsrechnung oder eine erhaltene Gutschrift: deren Hinweis
  // geht vor. Keine Ausgabe vorschlagen und keine Belegdaten speichern; den Grund nennen schon die Hinweise aus toFields
  const keinBeleg = ausgelesen.keinBeleg === true && !hint;
  const fields = keinBeleg ? ohneBelegdaten(ausgelesen) : ausgelesen;
  const keineAusgabe = Boolean(hint) || keinBeleg;
  const company = await loadCompany();
  const { category, payment, privateShare, positionen } = await vorschlaege(fields, categoryKnown, keineAusgabe, company.privateShares);
  await withActor(actor, async (tx) => {
    const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, id)).for("update");
    if (!doc || doc.lockedAt) return;
    // Während der Auslesung von Hand gespeichert (#3627): Was dort steht, gilt
    if (extractedBy === "ki" && doc.extractionStatus !== "laeuft") return;
    // Eine Vorlagegrundlage wird nicht neu ausgelesen (#3386): Der Hinweis „angekündigter Abschlag“/„Kein Beleg?“ und die
    // Sperre bleiben, wie sie sind; die Auslesung gilt trotzdem als beendet, sonst bliebe der Beleg auf „läuft“ gesperrt
    if (await vorlagegrundlageInTx(tx, id)) {
      const auslesung = doc.extraction ? "fertig" : "keine";
      await tx
        .update(schema.documents)
        .set({ extractionStatus: auslesung, extractionError: null, extractionQueuePosition: null, updatedAt: new Date() })
        .where(eq(schema.documents.id, id));
      return;
    }
    const girocode = extractedBy === "ki" && !istERechnung(doc) ? girocodeAus(await auslesungFuerGirocode(doc, tx)) : null;
    const statedGross = fields.statedGross ?? (!keineAusgabe && fields.currency === "EUR" ? belegBetrag(girocode?.amount) : null);
    const vorgabe = await ladeVorgabe(tx, id);
    // Vertrag ohne Belegdaten (#3389): Ein Datum am Dateinamenanfang gilt als Belegdatum; ein ausgelesenes bleibt.
    const documentDate = fields.documentDate ?? (keinBeleg ? datumAusDateiname(doc.filename) : null);
    // Neu ausgelesen bleibt die Steuerbehandlung; § 13b und Erwerbsteuer rechnet der Server aus dem Netto. Ist am Beleg noch
    // nichts gewählt, gilt der Vorschlag aus dem Beleg (Reverse-Charge-Hinweis, #1054), nicht bei eigener Ausgangsrechnung (§ 13b Abs. 5 UStG)
    const reverseCharge = doc.reverseCharge ?? (keineAusgabe ? null : (fields.reverseCharge ?? null));
    // Fremdwährung: die ausgelesenen Beträge sind die Originalbeträge; Euro mit dem USt-Kurs des Monats, sobald es ihn
    // gibt, nach Leistungszeitraum und Steuerbehandlung (kursdatumBeleg)
    const { serviceFrom = null, serviceTo = null } = fields;
    const rate = await resolveRate(
      tx,
      { currency: fields.currency, documentDate, serviceFrom, serviceTo, reverseCharge, exchangeRate: null, exchangeRateDate: null },
      null,
      company.tageskurs,
    );
    // Mit dem Kurs des Monats ist der Hinweis auf den fehlenden Kurs erledigt, ohne Vorsteuerabzug der auf den Haken § 24
    const firma = await firmaDesBelegs(tx, company, { documentDate, serviceFrom, serviceTo });
    const rateWarnings = hinweiseAmBeleg(fields, Boolean(rate.exchangeRate), abziehbarerAnteil(firma, doc.vorsteuerAnteil) > 0, Boolean(reverseCharge));
    const warnings = hint ? [hint, ...rateWarnings.filter((w) => !w.startsWith(KEIN_BELEG_HINWEIS))] : rateWarnings;
    // Der Beleg weist bei § 13b 0 % aus; gebucht wird mit dem Satz, den der Leistungsempfänger schuldet (§ 12 Abs. 1
    // UStG, 19 %; einen ermäßigten Satz stellt der Nutzer von Hand ein). Die Zeilen ziehen mit, sonst passten sie nicht
    // zu den Beträgen und das Buchen scheiterte an satzIssues
    const mitSatz = <T extends { taxRate: number }>(row: T): T => (reverseCharge && row.taxRate === 0 ? { ...row, taxRate: 1900 } : row);
    const rows = fields.amounts.map(mitSatz);
    const extracted = amountsByRate(rows).map((a) => ({ ...a, originalNet: a.net, originalTax: a.tax }));
    const amounts = euroAmounts({ currency: fields.currency, exchangeRate: rate.exchangeRate, reverseCharge, amounts: extracted });
    // Ein anderer eigener Satz aus der Auslesung braucht einen neuen Haken § 24 (#696)
    const dateFields = { documentDate, serviceFrom, serviceTo, reverseCharge };
    const rates = amounts.map((a) => a.taxRate);
    const averageTaxRateApplies = await confirmationOnSave(tx, doc, { ...dateFields, applies: doc.averageTaxRateApplies, rates });
    await tx.delete(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id));
    if (amounts.length > 0) {
      await tx.insert(schema.documentAmounts).values(amounts.map((a) => ({ documentId: id, ...a })));
    }
    // Neu ausgelesen gilt die ausgelesene Kategorie als Position je Satz, der Privatanteil der Firmendaten gleich
    // abgespalten (#1975); frühere Positionen passten zu den alten Beträgen, nur ihre Kostenstelle bleibt (#3501)
    const kontierung = { category, privateShare, fremd: fields.currency !== "EUR", abrechnung: Boolean(fields.abrechnung) };
    const zeilen = mitPositionsvorschlag((fields.positionen ?? []).map(mitSatz), positionen, { ...fields, reverseCharge }, company.privateShares);
    await schreibePositionenMitVorgabe(tx, id, vorgabe, kontierung, amounts, zeilen);
    await tx
      .update(schema.documents)
      .set({
        supplierName: fields.supplierName,
        supplierUstId: fields.supplierUstId,
        // Anderer Lieferant ausgelesen: die Verknüpfung zum Kontakt passt nicht mehr (wie beim Ändern von Hand)
        supplierContactId: fields.supplierName === doc.supplierName ? doc.supplierContactId : null,
        invoiceNumber: fields.invoiceNumber,
        documentDate,
        dueDate: fields.dueDate,
        serviceFrom: fields.serviceFrom,
        serviceTo: fields.serviceTo,
        currency: fields.currency,
        ...rate,
        // Kategorie und Privatanteil stehen in den Positionen; ein eigenes Konto der alten Kategorie passt nicht mehr
        category: null,
        ownAccountId: null,
        ...(payment ? { payment } : {}),
        paidAt: gueltigesBezahltAm(payment ?? doc.payment, doc.paidAt, documentDate), // #3625: sonst Belegdatum wie ohne Angabe
        privateShare: 0,
        ...totalsOf(amounts, reverseCharge),
        statedGross,
        // Die drei Zeilen der Abrechnung, damit die Maske die Positionen später gegen die Kostensumme halten kann (#3005)
        abrechnung: fields.abrechnung ?? null,
        averageTaxRateApplies,
        ...(reverseCharge && !doc.reverseCharge ? { reverseCharge } : {}),
        extractedBy,
        // Ein wartender Beleg ist wieder zu prüfen: Gebucht wird nur, was der Nutzer freigegeben hat
        status: "neu",
        gbrPartnerNumber: null,
        wartendVon: null,
        extractionStatus: "fertig",
        extractionQueuePosition: null,
        extractionError: warnings.length > 0 ? warnings.join(" · ") : null,
        extraction: auslesungMitHerkunft(doc, { ...raw, ...record, ...(girocode ? { girocode } : {}) }, { ...fields, statedGross }, keinBeleg),
        updatedAt: new Date(),
      })
      .where(eq(schema.documents.id, id));
  });
}

/** Textebene eines PDFs für die Erkennung eigener Rechnungen; Fotos haben keine */
function textLinesOf(bytes: Uint8Array, kind: string) {
  return kind === "pdf" ? pdfTextLines(bytes) : Promise.resolve(null);
}

/**
 * Reiht Belege zur KI-Auslesung ein (extraction-queue.ts) und stößt die Warteschlange an; mit `first` vor allen
 * Wartenden. Gibt die Zahl der eingereihten Belege und den Durchgang zurück, der sie ausliest.
 */
export async function queueExtraction(actor: string, ids: readonly string[], options: { first?: boolean } = {}) {
  const queued = await enqueue(actor, ids, options);
  return { queued, work: kick(extractQueued) };
}

/**
 * „Mit KI neu auslesen“ an einem Beleg (#3386): Eine Vorlagegrundlage (abgelegt oder in Vorlage übernommen) wird nicht
 * neu ausgelesen; der direkte Aufruf bekommt dieselbe Meldung wie der gesperrte Menüpunkt. Sonst vor allen Wartenden.
 */
export async function reextractQueued(actor: string, id: string) {
  if (await vorlagegrundlageLautKi(id)) throw new DocumentError(VORLAGE_NEU_AUSLESEN_TEXT);
  return queueExtraction(actor, [id], { first: true });
}

/** Nach einem Neustart oder „Fortsetzen“: abgebrochene Auslesungen wieder einreihen und die Warteschlange weiterlaufen lassen */
export async function resumeExtractionQueue(): Promise<void> {
  await requeueInterrupted();
  await kick(extractQueued);
}

/** Fällige Wiederholungen nach einem vorübergehenden Fehler (#3627) jetzt einreihen, und jede Minute ab dem Start */
export const runDueExtractionRetries = () => runDueRetries(extractQueued);
export const startExtractionRetries = () => startRetries(extractQueued);

/** Ein Beleg aus der Warteschlange, schon auf „läuft“; Fehler stehen danach am Beleg */
async function extractQueued(id: string, gate: RequestGate): Promise<void> {
  const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, id));
  if (!doc || doc.lockedAt) return;
  // Inzwischen eine Vorlagegrundlage (#3386), etwa abgelegt oder an einer Vorlage mit derselben Datei — auch wenn der
  // Beleg gerade wartet oder läuft und die bisherige Auslesung noch steht: Er wird nicht ausgelesen und behält Auslesung samt Hinweis
  if (await vorlagegrundlageLautKi(id)) {
    await withActor(SYSTEM_ACTOR, (tx) =>
      tx
        .update(schema.documents)
        .set({ extractionStatus: doc.extraction ? "fertig" : "keine", extractionError: null, extractionQueuePosition: null, updatedAt: new Date() })
        .where(eq(schema.documents.id, id)),
    );
    return;
  }
  try {
    const bytes = await loadFile(doc.sha256);
    const sniffed = sniff(bytes);
    if (!sniffed) throw new DocumentError("Dateityp unbekannt");
    const [{ extraction, fields }, lines] = await Promise.all([
      extractDocument(bytes, sniffed.kind, undefined, undefined, gate, await ocrTextZuDatei(doc.sha256)),
      textLinesOf(bytes, sniffed.kind),
    ]);
    const gross = totalsOf(fields.amounts).gross;
    // Der gedruckte Betrag trägt das Vorzeichen; die ausgelesenen Beträge sind nach `istGutschrift` gedreht
    const gedruckt = extraction.brutto ? (decimalToCentsGerundet(extraction.brutto)?.cents ?? gross) : gross;
    const { ownInvoice, creditNote } = await detectBeleg({
      lines,
      parties: partiesOfExtraction(extraction),
      invoiceNumber: fields.invoiceNumber,
      gross,
      printedGross: gedruckt,
      currency: fields.currency,
      issuerName: fields.supplierName,
    });
    await applyFields(SYSTEM_ACTOR, id, fields, "ki", extraction, true, ownInvoice, creditNote);
  } catch (error) {
    await failExtraction(id, doc.extractionAttempt, error);
  }
}

/**
 * Legt einen Beleg ab. E-Rechnungen werden sofort gelesen; andere PDFs und Fotos
 * gehen an die KI-Auslesung im Hintergrund, falls eingerichtet. Mit externer Referenz (REST-API) liefert dieselbe
 * Referenz den vorhandenen Beleg, auch bei gleichzeitigen Anfragen.
 */
export async function uploadDocument(actor: string, file: { bytes: Uint8Array; filename: string }, options: UploadOptions = {}): Promise<UploadResult> {
  const result = await aufnehmen(actor, file, options);
  // Erst nach dem Lesen der E-Rechnung: Die Zusatzfelder der Ablage nennen Nummer und Lieferant (#1859)
  if (!result.duplicate) deliverSoon();
  return result;
}

async function aufnehmen(actor: string, file: { bytes: Uint8Array; filename: string }, options: UploadOptions): Promise<UploadResult> {
  const problem = documentFileProblem(file);
  if (problem) throw new DocumentError(problem.message);
  const type = sniff(file.bytes)!;
  const result = await insertDocument(
    actor,
    {
      bytes: file.bytes,
      filename: belegDateiname(file.filename, type.kind),
      mimeType: type.mimeType,
      note: options.note ?? "",
      reference: options.reference ?? null,
      // Eine XML-Datei ist selbst Text und geht nie an die KI
      ocrText: type.kind === "xml" ? undefined : options.ocrText,
    },
    options.fields ?? null,
    options.kostenstellen,
  );
  if (result.duplicate) return result;
  const { id } = result;

  // Textebene für die Suche (#2160), neben Auslesung und Erkennung; was hier ausfällt, holt der Nachlauf nach.
  // Mitgespeicherter OCR-Text (#1685) bleibt immer stehen, deshalb spart ein gespeicherter OCR-Text den MuPDF-Lauf.
  if (type.kind === "pdf" && !result.hatOcrText) {
    const text = textebeneNachUpload({ quelle: "beleg", id }, file.bytes);
    await (options.background ? options.background(text) : text);
  }
  if (options.fields) {
    await merkeERechnung(actor, id, { ...file, mimeType: type.mimeType });
    return { id, duplicate: false };
  }

  if (type.kind === "pdf" || type.kind === "xml") {
    try {
      const einvoice = await readEInvoice({ bytes: file.bytes, mimeType: type.mimeType, filename: file.filename });
      if (einvoice) {
        const { invoice } = einvoice;
        const lines = await textLinesOf(file.bytes, type.kind);
        // Bei einer E-Rechnung ist der Aussteller der Käufer: Er stellt die Gutschrift aus (Typ 389, § 14 Abs. 2 Satz 5 UStG)
        const { ownInvoice, creditNote } = await detectBeleg({
          lines,
          parties: partiesOfEInvoice(invoice),
          invoiceNumber: invoice.number,
          gross: invoice.gross + invoice.rounding,
          currency: invoice.currency,
          typeCode: invoice.typeCode,
          isCreditNote: invoice.isCreditNote,
          correctsInvoice: (invoice.precedingInvoices?.length ?? 0) > 0,
          issuerName: invoice.buyer?.name,
        });
        await applyFields(actor, id, fieldsFromEInvoice(invoice), einvoice.source, { ...invoice }, false, ownInvoice, creditNote);
        return { id, duplicate: false };
      }
    } catch (error) {
      if (type.kind === "xml") {
        // Meldungen für den Nutzer übernehmen; Interna wie Datenbankfehler gehören ins Server-Log
        await setExtractionFailed(actor, id, userMessage(error) ?? describeExtractionError(error));
        return { id, duplicate: false };
      }
    }
  }

  const ai = await extractionAvailable();
  // Auch ohne KI lassen sich eigene Rechnungen und erhaltene Gutschriften an der Textebene erkennen.
  const pdf = !ai && type.kind === "pdf" ? await pdfTextMitSeitenzahl(file.bytes) : null;
  if (pdf?.zeilen) {
    const erkannt = await detectBeleg({ lines: pdf.zeilen });
    if (erkannt) await applyBelegHinweis(actor, id, erkannt.ownInvoice, erkannt.creditNote);
  }
  // Ein unlesbares PDF nicht erneut öffnen. Das würde je defektem Postfachanhang einen weiteren PDF-Prozess starten.
  if (pdf?.seiten !== 0) await merkeGirocode(actor, id, file.bytes, type.kind, pdf?.seiten);

  if (ai && (type.kind === "pdf" || type.kind === "jpeg" || type.kind === "png" || type.kind === "webp")) {
    // Vorn in die Warteschlange, wie die Liste ihn oben zeigt: Ausgelesen wird dort von oben nach unten
    const { work } = await queueExtraction(actor, [id], { first: true });
    await (options.background ? options.background(work) : work);
  }
  return { id, duplicate: false };
}

export { deleteDocument } from "./ablegen.ts";

export async function updateDocument(actor: string, id: string, input: DocumentInput): Promise<string> {
  return withActor(actor, (tx) => updateDocumentIn(tx, id, input));
}

export async function getDocument(id: string) {
  let [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, id));
  if (!doc) return null;
  // Nur lesend (Steuerberatung) bleibt der Beleg, wie er ist; freigeben darf ihn erst der Inhaber beim Öffnen
  if (doc.extractionStatus === "laeuft" && doc.extractionQueuePosition === null && !isRunning(id) && !isReadOnly()) {
    // Vor der Warteschlange (#1735) begonnen und vom Neustart abgebrochen: Beleg wieder freigeben statt ewig „läuft“.
    // Was mit Platz in der Warteschlange abbrach, reiht resumeExtractionQueue beim Start wieder ein
    [doc] = await withActor("system:auslesung", (tx) =>
      tx
        .update(schema.documents)
        .set({ extractionStatus: "fehler", extractionError: "Die Auslesung wurde unterbrochen. Bitte erneut auslesen oder von Hand ausfüllen." })
        .where(and(eq(schema.documents.id, id), eq(schema.documents.extractionStatus, "laeuft"), sql`${schema.documents.lockedAt} is null`))
        .returning(),
    );
    [doc] = doc ? [doc] : await db.select().from(schema.documents).where(eq(schema.documents.id, id));
    if (!doc) return null;
  }
  const amounts = await db.select().from(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id)).orderBy(desc(schema.documentAmounts.taxRate));
  return { document: doc, amounts, positionen: await loadPositionen(id) };
}

/** Bucht den Beleg (Aufwand + Vorsteuer an Verbindlichkeiten bzw. Privateinlage) und sperrt ihn. */
export async function bookDocument(actor: string, id: string, optionen: BelegBuchenOptionen = {}): Promise<void> {
  await withActor(actor, (tx) => bookDocumentIn(tx, id, optionen));
}

/** Vorsteuer aus gebuchten Belegen eines Monats oder Quartals (nach Belegdatum), für Kz 66; ohne die vorgetragene aus einer Eröffnung */
export async function inputTaxForPeriod(period: VatPeriod): Promise<number> {
  const { start, end } = periodRange(period);
  const company = await loadCompany();
  const vorsteuer = Object.values(ACCOUNTS[company.kontenrahmen].vorsteuer);
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${schema.journalLines.debit} - ${schema.journalLines.credit}), 0)` })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .where(
      and(
        gte(schema.journalEntries.date, start),
        lt(schema.journalEntries.date, end),
        inArray(schema.journalLines.account, vorsteuer),
        ne(schema.journalEntries.sourceType, "eroeffnung"),
      ),
    );
  return Number(row?.total ?? 0);
}
