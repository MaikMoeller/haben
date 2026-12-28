import {
  KAUTION_IN_KORREKTUR,
  arbeitskostenFelder,
  computeInvoice,
  discountColumns,
  discountFromColumns,
  documentDiscountProblem,
  invoiceDueDate,
  invoiceEditProblem,
  sortSkonto,
  totalsFromTaxes,
  type InvoiceCalculation,
  type PriceMode,
  type TaxTreatment,
  type UnitLabel,
  zahlungsVorgabe,
} from "@haben/core";
import { asc, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import {
  bankverbindungNachIban,
  contactPersonProblem,
  contactRoleProblem,
  loadCompany,
  standardTexte,
  type Company,
  type RateFields,
} from "../stammdaten/index.ts";
import { allLines, assertDeductionsCovered, type DeductionOptions, type GezeigterAbzug } from "./advance-deductions.ts";
import { lockInvoice, lockInvoices } from "./advance-vat.ts";
import { attachmentFiles, removeFiles, unusedFiles } from "./attachments.ts";
import { bankverbindungFuerEntwurf } from "./beleg-bankverbindung.ts";
import { rechnungsentwurfMarkenprofil } from "./beleg-markenprofil.ts";
import { draftRate, MAX_EURO_CENTS } from "./draft-rate.ts";
import { assertDraftVersion, draftVersion } from "./draft-version.ts";
import { effectivePriceMode, type DraftInput, type LineInput } from "./draft-schema.ts";
import { factoringPaymentProblem, factoringSchema } from "./factoring.ts";
import { withExternalSequence } from "./external-sequence.ts";
import { InvoiceError } from "./invoice-error.ts";
import { replacementQuote } from "./invoice-replacement.ts";
import { correctionBasis, correctionTaxes, euroTaxes, storeInvoiceTaxes, type CorrectionBasis } from "./invoice-taxes.ts";
import type { Invoice, InvoiceLine } from "./invoices.ts";
import { assertDeliveryNotes, lockForNotes, referenceAfterRelease } from "./delivery-note-check.ts";
import { draftMandateProblem, paymentColumns } from "./lastschrift.ts";
import { kostenstellenNachApiAenderung, mitMarkenKostenstellen, pruefeApiPositionen } from "./marken-kostenstellen.ts";
import { customerChangeProblem } from "./leistungen-kunde.ts";
import { lineLayout } from "./draft-line.ts";
import { lineRows } from "./draft-line-rows.ts";
import { deliveryAddressColumn } from "./delivery-address.ts";
import { referenceColumns } from "./order-references.ts";
import { assertQuotesLocked, checkQuote, lockQuotes, quotesTouching, syncQuoteBilling } from "./quote-billing.ts";
import { pruefeErloeskonten } from "./rechnungs-erloeskonten.ts";
import { positionenMitVorgabe, pruefeKostenstellenDesEntwurfs } from "./rechnungs-kostenstellen.ts";
import { outgoingTaxColumns } from "./tax-details.ts";

/* Rechnungsentwürfe anlegen, ändern und löschen, samt Positionen, Summen und Steuerzeilen */

/**
 * Abzüge aus älteren Korrekturentwürfen einer Schlussrechnung: Der Editor zeigt sie nur an, Haben behält sie beim
 * Speichern. So bleiben sie wie in der Schlussrechnung außerhalb der Grundlage des Gesamtrabatts (discountBasis).
 */
async function keptDeductions(tx: Tx, invoiceId: string): Promise<LineInput[]> {
  const rows = await tx.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, invoiceId)).orderBy(asc(schema.invoiceLines.position));
  return rows.flatMap((line) => (line.deductionOf ? [{ ...lineInputOf(line), deductionOf: line.deductionOf }] : []));
}

/** Gespeicherte Position als Eingabe, mit Positionsrabatt */
export const lineInputOf = (line: InvoiceLine): LineInput => ({
  description: line.description,
  detail: line.detail,
  itemNumber: line.itemNumber,
  quantity: line.quantity,
  unit: line.unit as UnitLabel,
  unitPrice: line.unitPrice,
  taxRate: line.taxRate as 1900 | 700 | 0,
  kost1Id: line.kost1Id,
  kost2Id: line.kost2Id,
  ownAccountId: line.ownAccountId,
  discount: discountFromColumns(line.discountPercent, line.discountAmount),
  ...arbeitskostenFelder(line),
  ...lineLayout(line),
  confirmationPosition: line.confirmationPosition,
  deliveryNoteId: line.deliveryNoteId,
  kaution: line.kaution ?? false,
});

/** Positionen und Steuerzeilen eines Entwurfs speichern, wie sie draftValues berechnet hat */
async function storeLines(
  tx: Tx,
  invoice: Pick<Invoice, "id" | "orderConfirmationId" | "kind">,
  lines: LineInput[],
  { lineNets }: InvoiceCalculation,
  taxes: ReturnType<typeof euroTaxes>,
) {
  const invoiceId = invoice.id;
  await tx.delete(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, invoiceId));
  if (lines.length > 0) await tx.insert(schema.invoiceLines).values(lineRows(invoice, lines, lineNets));
  await storeInvoiceTaxes(tx, invoiceId, taxes);
}

/**
 * Felder eines Entwurfs samt Summen. Netto und Umsatzsteuer je Satz werden nur hier berechnet (und für die Korrektur beim
 * Festschreiben in correctionRecalculation); danach lesen alle anderen Stellen die gespeicherten Werte (invoice_taxes).
 * Eine Korrektur bekommt mit `basis` den Gesamtstand ihrer Rechnung: Ihre Steuer ist die Differenz der Stände (#2079).
 */
function draftValues(
  input: DraftInput,
  bundesland: Company["bundesland"],
  lines: LineInput[],
  rate: { currency: string } & RateFields,
  kind = "rechnung",
  basis?: CorrectionBasis,
) {
  if (kind === "korrektur" && lines.some((line) => line.kaution)) throw new InvoiceError(`${KAUTION_IN_KORREKTUR}.`);
  const priceMode = effectivePriceMode(input);
  const own = computeInvoice(lines, priceMode, input.discount ?? null);
  // Gebucht wird in Euro: bei Fremdwährung je Satz mit dem Kurs umgerechnet
  const { calculation, taxes } = basis
    ? correctionTaxes(own, lines, priceMode, basis, rate.currency, rate.exchangeRate)
    : { calculation: own, taxes: euroTaxes(own.totals.taxes, rate.currency, rate.exchangeRate) };
  if (rate.currency !== "EUR" && taxes.some((t) => Math.abs(t.base) > MAX_EURO_CENTS || Math.abs(t.tax) > MAX_EURO_CENTS)) {
    throw new InvoiceError("Der umgerechnete Betrag ist zu groß. Stimmt der Kurs (1 EUR = … Fremdwährung)?");
  }
  // Eine Kaution gibt es nur in Euro (kautionProblem), sie braucht keinen Kurs
  const totals = totalsFromTaxes(taxes, own.totals.kaution);
  const payment = paymentColumns(input, kind);
  const factoring = input.factoring ? factoringSchema.safeParse(input.factoring) : null;
  if (factoring) {
    if (kind !== "rechnung" || payment.paymentMethod !== "ueberweisung") throw new InvoiceError(factoringPaymentProblem);
    if (!factoring.success) throw new InvoiceError(factoring.error.issues[0]?.message ?? "Abweichender Zahlungsempfänger ist ungültig.");
  }
  const values = {
    contactId: input.contactId,
    defaultKost1Id: input.defaultKost1Id ?? null,
    defaultKost2Id: input.defaultKost2Id ?? null,
    contactPersonId: input.contactPersonId ?? null,
    issueDate: input.issueDate,
    serviceFrom: input.serviceFrom,
    serviceTo: input.serviceTo,
    paymentTermDays: input.paymentTermDays,
    dueDate: invoiceDueDate(input.issueDate, input.paymentTermDays, bundesland),
    // Skonto nur in Euro: Der Bankabgleich erkennt ihn am Euro-Betrag (draftSchema); ein Angebot in Fremdwährung kann
    // keinen mitbringen (#516)
    skonto: rate.currency !== "EUR" || input.paymentMethod === "bereits_bezahlt" ? [] : sortSkonto(input.skonto ?? []),
    format: input.format,
    intro: input.intro ?? "",
    note: input.note,
    propertyRetention: input.propertyRetention ?? false,
    groupedNumbering: input.groupedNumbering ?? false,
    attachmentsInEInvoice: input.attachmentsInEInvoice ?? false,
    ...referenceColumns(input),
    deliveryAddress: deliveryAddressColumn(input.deliveryAddress),
    ...outgoingTaxColumns(input),
    priceMode,
    language: input.language ?? "de",
    variant: input.variant ?? null,
    advanceType: input.variant === "abschlag" ? (input.advanceType ?? "anzahlung") : null,
    quoteId: input.quoteId ?? null,
    ...discountColumns(input.discount),
    ...payment,
    factoring: factoring?.data ?? null,
    ...rate,
    net: totals.net,
    tax: totals.tax,
    gross: totals.gross,
    updatedAt: new Date(),
  };
  return { values, calculation, taxes };
}

/** Zahlungskonto des Entwurfs (#1887). Eine Lastschrift zieht auf das Gläubigerkonto aus den Firmendaten ein: dann gilt der Standard. */
function entwurfsBankverbindung(
  tx: Tx,
  values: { contactId: string | null; paymentMethod: string },
  gewaehlt: string | null | undefined,
  bisher: { bankverbindungId: string | null; contactId: string | null } | null,
): Promise<string | null> {
  if (values.paymentMethod === "lastschrift") return Promise.resolve(null);
  return bankverbindungFuerEntwurf(tx, gewaehlt, values.contactId, bisher, (m) => new InvoiceError(m));
}

async function kontoDerRechnung(tx: Tx, invoiceId: string): Promise<string | null> {
  const [original] = await tx.select({ seller: schema.invoices.seller }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  return (await bankverbindungNachIban(tx, original?.seller?.iban)) ?? null;
}

type DraftExtra = Partial<
  Pick<Invoice, "kind" | "correctsId" | "recurringId" | "recurringDate" | "externalSource" | "externalId" | "paymentPlanRow" | "orderConfirmationId">
>;

/** Rechnungen gehen an Kunden; ein Lieferant oder ein unbekannter Kontakt passt nicht */
export async function assertCustomer(tx: Tx, contactId: string | null | undefined) {
  if (!contactId) return;
  const problem = await contactRoleProblem(tx, contactId, "kunde");
  if (problem) throw new InvoiceError(problem);
}

/** Mit dem Stand des Entwurfs (draft-version.ts), wie updateDraft */
export async function createDraft(actor: string, input: DraftInput, extra: DraftExtra = {}, options: DeductionOptions = {}) {
  return withActor(actor, async (tx) => {
    // Storno, Korrektur und der Lauf einer Vorlage übernehmen den Kunden; gewählt wird er nur bei einer neuen Rechnung
    if (!extra.correctsId && !extra.recurringId) await assertCustomer(tx, input.contactId);
    const invoice = await insertDraft(tx, input, extra, options);
    return { ...invoice, version: (await draftVersion(tx, "rechnung", invoice.id))! };
  });
}

/** Abschlags-, Korrektur- und Ersatzbezüge im Anschluss an die Angebote sperren. */
async function lockDraftReferences(tx: Tx, input: DraftInput, draftId: string | null, kind: Invoice["kind"], correctsId?: string | null) {
  // Angebot zuerst, Bezüge vor dem Audit-Eintrag sperren. Sonst wartet eine parallele Zahlung auf die Kette.
  const references = [...(input.deducts ?? []), correctsId, input.replacesInvoiceId].filter((id): id is string => Boolean(id));
  await lockInvoices(tx, references);
  let quoteId = input.quoteId;
  for (const id of [...new Set(references)].sort()) {
    const original = await lockInvoice(tx, id);
    if (id === input.replacesInvoiceId) quoteId = replacementQuote(original, draftId, kind, input.variant ?? null, quoteId);
  }
  return quoteId;
}

/** Legt einen Entwurf in einer laufenden Transaktion an, z. B. zusammen mit dem Festschreiben (Storno) */
export async function insertDraft(tx: Tx, draft: DraftInput, extra: DraftExtra = {}, options: DeductionOptions = {}): Promise<Invoice> {
  const kind = extra.kind ?? "rechnung";
  // Storno und Korrektur belegen keinen Lieferschein; der Storno hält hier schon die Rechnung und wartete sonst verkehrt herum
  if (kind === "rechnung") await lockForNotes(tx, null, draft.lines);
  await lockQuotes(tx, await quotesTouching(tx, [draft.replacesInvoiceId], [draft.quoteId]));
  const quoteId = await lockDraftReferences(tx, draft, null, kind, extra.correctsId);
  const letterheadProfileId = await rechnungsentwurfMarkenprofil(tx, draft, draft.letterheadProfileId, null, extra.correctsId);
  const input = await mitMarkenKostenstellen(tx, { ...draft, quoteId }, letterheadProfileId, extra.correctsId);
  const { bundesland } = await loadCompany(tx);
  await checkQuote(tx, input.quoteId);
  const lines = await allLines(tx, null, input, options.gezeigt);
  await assertDeliveryNotes(tx, { id: null, kind, contactId: input.contactId, correctsId: extra.correctsId ?? null }, lines);
  const basis = extra.kind === "korrektur" && extra.correctsId ? await correctionBasis(tx, extra.correctsId) : undefined;
  const rate = await draftRate(tx, input, extra.correctsId ?? null, null);
  const { values, calculation, taxes } = draftValues(input, bundesland, lines, rate, extra.kind, basis);
  const mandateProblem = await draftMandateProblem(tx, values, values.contactId, values.dueDate);
  if (mandateProblem) throw new InvoiceError(mandateProblem);
  const personProblem = await contactPersonProblem(tx, values.contactId, values.contactPersonId);
  if (personProblem) throw new InvoiceError(personProblem);
  // Storno und Korrektur nennen das weitere Zahlungskonto der Rechnung, solange es das Konto gibt; sonst wie jeder neue
  // Beleg das heutige Standardkonto, auch wenn die Firma ihre IBAN seit der Rechnung geändert hat
  const bankverbindungId = extra.correctsId
    ? await kontoDerRechnung(tx, extra.correctsId)
    : await entwurfsBankverbindung(tx, values, input.bankverbindungId, null);
  await pruefeKostenstellenDesEntwurfs(tx, input, lines, extra.correctsId ?? input.replacesInvoiceId ?? null);
  await pruefeErloeskonten(tx, input, lines, extra.correctsId ?? input.replacesInvoiceId ?? null);
  const columns = await withExternalSequence(tx, extra);
  const [invoice] = await tx
    .insert(schema.invoices)
    .values({ ...values, ...columns, bankverbindungId, letterheadProfileId, replacesInvoiceId: input.replacesInvoiceId ?? null })
    .returning();
  if (options.checkDeductions) assertDeductionsCovered({ variant: invoice!.variant, gross: calculation.totals.gross }, lines);
  await storeLines(tx, invoice!, lines, calculation, taxes);
  await syncQuoteBilling(tx, [invoice!.quoteId]);
  return invoice!;
}

export async function lockDraft(tx: Tx, id: string): Promise<Invoice> {
  const invoice = await lockInvoice(tx, id);
  if (!invoice) throw new InvoiceError("Rechnung nicht gefunden.");
  const problem = invoiceEditProblem(invoice);
  if (problem) throw new InvoiceError(problem);
  return invoice;
}

type ApiPositionen = "ersetzen" | "beibehalten";

/**
 * Speichert den Entwurf; `version` ist sein neuer Stand, mit dem das Festschreiben ihn prüft. Mit `basis` nur, wenn der
 * Entwurf noch auf diesem Stand ist (Speichern vor dem Festschreiben, draft-version.ts), mit `gezeigt` nur, wenn die Abzüge
 * noch die aus dem Formular sind
 */
export async function updateDraft(actor: string, id: string, proposed: DraftInput, basis?: string, api?: ApiPositionen, gezeigt?: GezeigterAbzug[]) {
  return withActor(actor, async (tx) => {
    await lockForNotes(tx, id, proposed.lines);
    const quoteIds = await lockQuotes(tx, await quotesTouching(tx, [id, proposed.replacesInvoiceId], [proposed.quoteId]));
    // Bisherige und neue Abschläge gemeinsam, sonst warten zwei Entwürfe mit denselben Abschlägen aufeinander
    await lockInvoices(tx, [id, ...(proposed.deducts ?? [])]);
    const draft = await lockDraft(tx, id);
    await assertDraftVersion(tx, "rechnung", id, basis, (message) => new InvoiceError(message));
    const apiAenderung = api !== undefined;
    const replacesInvoiceId = proposed.replacesInvoiceId === undefined ? draft.replacesInvoiceId : proposed.replacesInvoiceId;
    if (api === "ersetzen") await pruefeApiPositionen(tx, draft, replacesInvoiceId);
    await assertQuotesLocked(tx, quoteIds, [id, replacesInvoiceId], [proposed.quoteId]);
    const quoteId = await lockDraftReferences(tx, { ...proposed, replacesInvoiceId }, id, draft.kind);
    const positionen =
      api === "beibehalten"
        ? await tx.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, id)).orderBy(asc(schema.invoiceLines.position))
        : undefined;
    const letterheadProfileId = await rechnungsentwurfMarkenprofil(tx, proposed, proposed.letterheadProfileId, draft);
    const eingabe = {
      ...proposed,
      quoteId,
      replacesInvoiceId,
      // REST kann keine Kostenvorgaben setzen. Dort zählt der unter Sperre gelesene Entwurf.
      defaultKost1Id: apiAenderung || proposed.defaultKost1Id === undefined ? draft.defaultKost1Id : proposed.defaultKost1Id,
      defaultKost2Id: apiAenderung || proposed.defaultKost2Id === undefined ? draft.defaultKost2Id : proposed.defaultKost2Id,
      factoring: apiAenderung || proposed.factoring === undefined ? draft.factoring : proposed.factoring,
      lines: positionen?.filter((line) => !line.deductionOf).map(lineInputOf) ?? proposed.lines,
    };
    const input = apiAenderung ? await kostenstellenNachApiAenderung(tx, eingabe, draft, letterheadProfileId) : eingabe;
    input.despatchAdviceReference = await referenceAfterRelease(tx, id, input);
    // Die API hat den Gesamtrabatt an Positionen geprüft, die sie vor der Sperre gelesen hat
    const discountProblem = positionen && documentDiscountProblem(input.lines, input.discount);
    if (discountProblem) throw new InvoiceError(`${discountProblem}.`, { felder: ["discount"] });
    // Nur ein neuer Kunde wird geprüft: ein Kontakt, der inzwischen kein Kunde mehr ist, bleibt an der Rechnung
    if (input.contactId !== draft.contactId) {
      const entriesProblem = await customerChangeProblem(tx, id, input.contactId);
      if (entriesProblem) throw new InvoiceError(entriesProblem);
      await assertCustomer(tx, input.contactId);
    }
    const { bundesland } = await loadCompany(tx);
    if (draft.kind === "rechnung") await checkQuote(tx, input.quoteId);
    const lines =
      draft.kind === "rechnung" ? await allLines(tx, id, input, gezeigt) : [...(await positionenMitVorgabe(tx, input)), ...(await keptDeductions(tx, id))];
    await assertDeliveryNotes(tx, { ...draft, contactId: input.contactId }, lines);
    if (input.variant && draft.kind !== "rechnung") throw new InvoiceError("Storno und Korrektur sind keine Abschlags- oder Schlussrechnung.");
    // Eine Korrektur rechnet wie die ursprüngliche Rechnung, netto oder brutto
    const rate = await draftRate(tx, input, draft.correctsId, draft);
    const { values, calculation, taxes } = draftValues(
      // Storno und Korrektur zahlt der Kunde nicht, also auch kein Skonto
      draft.kind === "rechnung" ? input : { ...input, priceMode: draft.priceMode, propertyRetention: draft.propertyRetention, quoteId: null, skonto: [] },
      bundesland,
      lines,
      rate,
      draft.kind,
      draft.kind === "korrektur" && draft.correctsId ? await correctionBasis(tx, draft.correctsId) : undefined,
    );
    const mandateProblem = await draftMandateProblem(tx, values, values.contactId, values.dueDate);
    if (mandateProblem) throw new InvoiceError(mandateProblem);
    // Die schon gewählte Person bleibt, auch wenn sie inzwischen deaktiviert ist; eine neue muss aktiv sein und zum Kunden gehören
    const personProblem = await contactPersonProblem(tx, values.contactId, values.contactPersonId, draft.contactPersonId);
    if (personProblem) throw new InvoiceError(personProblem);
    // Abschlag zu einer Zeile des Zahlungsplans: nur solange es ein Abschlag zu diesem Angebot bleibt
    const keepsPlanRow = values.variant === "abschlag" && values.quoteId === draft.quoteId;
    const bankverbindungId = await entwurfsBankverbindung(tx, values, input.bankverbindungId, draft);
    await pruefeKostenstellenDesEntwurfs(tx, input, lines, (apiAenderung && replacesInvoiceId) || id);
    await pruefeErloeskonten(tx, input, lines, (apiAenderung && replacesInvoiceId) || id);
    const [updated] = await tx
      .update(schema.invoices)
      .set({ ...values, bankverbindungId, letterheadProfileId, replacesInvoiceId, ...(keepsPlanRow ? {} : { paymentPlanRow: null }) })
      .where(eq(schema.invoices.id, id))
      .returning();
    if (apiAenderung) assertDeductionsCovered({ variant: updated!.variant, gross: calculation.totals.gross }, lines);
    await storeLines(tx, updated!, lines, calculation, taxes);
    // Bezug oder Rechnungsart geändert: das bisherige und das neue Angebot neu bewerten
    await syncQuoteBilling(tx, quoteIds);
    return { ...updated!, version: (await draftVersion(tx, "rechnung", id))! };
  });
}

export async function deleteDraft(actor: string, id: string) {
  const unused = await withActor(actor, async (tx) => {
    const quoteIds = await lockQuotes(tx, await quotesTouching(tx, [id]));
    await lockDraft(tx, id);
    await assertQuotesLocked(tx, quoteIds, [id]);
    // Aus einem Angebot entstanden: das Angebot lässt sich danach wieder abrechnen
    await tx.update(schema.quotes).set({ invoiceId: null, updatedAt: new Date() }).where(eq(schema.quotes.invoiceId, id));
    const files = await attachmentFiles(tx, id);
    // Anhänge gehen mit der Rechnung (on delete cascade)
    await tx.delete(schema.invoices).where(eq(schema.invoices.id, id));
    await syncQuoteBilling(tx, quoteIds);
    return unusedFiles(tx, files);
  });
  await removeFiles(unused);
}

/** Neue Rechnung mit den Vorgaben aus den Firmendaten; `profil` ist ihr Markenprofil (#245), null das Standardprofil */
export async function newDraftDefaults(today: string, profil: string | null = null) {
  // Standard-Textbausteine für Rechnungen (#1494): Kopftext als Einleitung, Fußtext als Hinweis
  const [company, standard] = await Promise.all([loadCompany(), standardTexte("rechnung", profil)]);
  return {
    contactId: null,
    issueDate: today,
    serviceFrom: null,
    serviceTo: null,
    ...zahlungsVorgabe(company, null),
    format: company.defaultFormat,
    intro: standard.kopf,
    note: standard.fuss,
    propertyRetention: false,
    groupedNumbering: false,
    attachmentsInEInvoice: false,
    deliveryAddress: null,
    taxTreatment: (company.kleinunternehmer ? "kleinunternehmer" : "regulaer") as TaxTreatment,
    exemptionReason: "",
    priceMode: "netto" as PriceMode,
    language: "de" as const,
    variant: null,
    deducts: [] as string[],
    lines: [{ description: "", quantity: 1000, unit: "Std." as UnitLabel, unitPrice: 0, taxRate: (company.kleinunternehmer ? 0 : 1900) as 1900 | 0 }],
  } satisfies DraftInput;
}
