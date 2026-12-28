import { arbeitsanteilColumns, addDays, discountColumns, QUOTE_VALID_DAYS, type PriceMode, type TaxTreatment, type UnitLabel } from "@haben/core";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { contactPersonProblem, contactRoleProblem, loadCompany, standardTexte } from "../stammdaten/index.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { lineLayout } from "./draft-line.ts";
import { effectivePriceMode } from "./draft-schema.ts";
import { bankverbindungFuerEntwurf } from "./beleg-bankverbindung.ts";
import { markenprofilFuerEntwurf } from "./beleg-markenprofil.ts";
import type { ExternalReference } from "./external-reference.ts";
import { lockFilesFirst, removeFiles, unusedFiles } from "./attachment-store.ts";
import { attachStoredToQuote, quoteAttachmentFiles } from "./quote-attachments.ts";
import { listQuoteDefaultAttachments } from "./quote-default-attachments.ts";
import { referenceColumns } from "./order-references.ts";
import { deliveryAddressColumn } from "./delivery-address.ts";
import { outgoingTaxColumns } from "./tax-details.ts";
import { quoteCalculation } from "./quote-calculation.ts";
import { lineImageColumns, lineImageFiles, lineImageHashes, withKnownImages } from "./quote-images.ts";
import { quoteDraftSchema, type Quote, type QuoteDraftInput } from "./quote-draft-schema.ts";
import { QuoteError } from "./quote-error.ts";
import { lockDraft } from "./quote-lock.ts";
import { assertDraftVersion, draftVersion } from "./draft-version.ts";

/* Angebotsentwürfe anlegen, ändern und löschen, dazu die Vorgaben für ein neues Angebot */

function lineRows(quoteId: string, input: QuoteDraftInput) {
  const { lineNets } = quoteCalculation(input.lines, effectivePriceMode(input), input.discount ?? null);
  return input.lines.map((line, index) => ({
    quoteId,
    position: index + 1,
    description: line.description,
    detail: line.detail?.trim() ?? "",
    itemNumber: line.itemNumber?.trim() ?? "",
    quantity: line.quantity,
    unit: line.unit,
    unitPrice: line.unitPrice,
    taxRate: line.taxRate,
    net: lineNets[index]!,
    ...discountColumns(line.discount),
    kind: line.kind ?? null,
    arbeitskosten: line.arbeitskosten ?? false,
    ...arbeitsanteilColumns(line.arbeitsanteil),
    ...lineLayout(line),
    ...lineImageColumns(line),
  }));
}

function draftValues(input: QuoteDraftInput, bankverbindungId: string | null, letterheadProfileId: string | null) {
  const priceMode = effectivePriceMode(input);
  const { totals } = quoteCalculation(input.lines, priceMode, input.discount ?? null);
  return {
    contactId: input.contactId,
    contactPersonId: input.contactPersonId ?? null,
    bankverbindungId,
    letterheadProfileId,
    issueDate: input.issueDate,
    validUntil: input.validUntil,
    serviceFrom: input.serviceFrom,
    serviceTo: input.serviceTo,
    intro: input.intro ?? "",
    note: input.note,
    ...referenceColumns(input),
    ...outgoingTaxColumns(input),
    priceMode,
    groupedNumbering: input.groupedNumbering ?? false,
    deliveryAddress: deliveryAddressColumn(input.deliveryAddress),
    language: input.language ?? "de",
    currency: input.currency ?? "EUR",
    ...discountColumns(input.discount),
    paymentPlan: input.paymentPlan ?? [],
    paymentPlanInConfirmation: (input.paymentPlan ?? []).length > 0 && (input.paymentPlanInConfirmation ?? false),
    net: totals.net,
    tax: totals.tax,
    gross: totals.gross,
    updatedAt: new Date(),
  };
}

/**
 * Legt den Entwurf an; parsed ist schon durch quoteDraftSchema gelaufen, die Bilder der Positionen sind gesperrt (lockFilesFirst).
 * `revision` nur für die nächste Fassung (quotes.ts)
 */
export async function insertQuoteDraft(
  tx: Tx,
  parsed: z.output<typeof quoteDraftSchema>,
  reference?: ExternalReference,
  revision?: { replacesQuoteId: string; revision: number },
): Promise<Quote> {
  const personProblem = await contactPersonProblem(tx, parsed.contactId, parsed.contactPersonId);
  if (personProblem) throw new QuoteError(personProblem);
  const bankverbindungId = await bankverbindungFuerEntwurf(tx, parsed.bankverbindungId, parsed.contactId, null, (m) => new QuoteError(m));
  const letterheadProfileId = await markenprofilFuerEntwurf(tx, parsed.letterheadProfileId, parsed.contactId, null, (m) => new QuoteError(m));
  const [quote] = await tx
    .insert(schema.quotes)
    .values({ ...draftValues(parsed, bankverbindungId, letterheadProfileId), ...reference, ...revision })
    .returning();
  const lines = await withKnownImages(tx, parsed.lines);
  if (lines.length > 0) await tx.insert(schema.quoteLines).values(lineRows(quote!.id, { ...parsed, lines }));
  return quote!;
}

/** Angebote gehen an Kunden; ein Lieferant oder ein unbekannter Kontakt passt nicht */
async function checkCustomer(tx: Tx, contactId: string | null) {
  if (!contactId) return;
  const problem = await contactRoleProblem(tx, contactId, "kunde");
  if (problem) throw new QuoteError(problem);
}

/** Neuer Entwurf; er bekommt die Standardanhänge aus den Einstellungen (#415) als eigene Anhänge */
export async function createQuoteDraft(actor: string, input: QuoteDraftInput, reference?: ExternalReference): Promise<Quote & { version: string }> {
  return withActor(actor, (tx) => createQuoteDraftInTransaction(tx, input, reference));
}

export async function createQuoteDraftInTransaction(tx: Tx, input: QuoteDraftInput, reference?: ExternalReference): Promise<Quote & { version: string }> {
  const parsed = quoteDraftSchema.parse(input);
  await checkCustomer(tx, parsed.contactId);
  const defaults = await listQuoteDefaultAttachments(tx);
  await lockFilesFirst(tx, [...defaults, ...lineImageFiles(parsed.lines)]);
  const quote = await insertQuoteDraft(tx, parsed, reference);
  // Mit ihrem Zeitpunkt aus den Einstellungen, wie beim Kopieren: so bleibt deren Reihenfolge
  await attachStoredToQuote(tx, quote.id, defaults);
  return { ...quote, version: (await draftVersion(tx, "angebot", quote.id))! };
}

/**
 * Speichert den Entwurf; `version` ist sein neuer Stand, mit dem das Festschreiben ihn prüft. Mit `basis` nur, wenn der
 * Entwurf noch auf diesem Stand ist (Speichern vor dem Festschreiben, draft-version.ts)
 */
export async function updateQuoteDraft(actor: string, id: string, input: QuoteDraftInput, basis?: string): Promise<Quote & { version: string }> {
  const parsed = quoteDraftSchema.parse(input);
  const { unused, ...saved } = await withActor(actor, async (tx) => {
    const draft = await lockDraft(tx, id);
    await assertDraftVersion(tx, "angebot", id, basis, (message) => new QuoteError(message));
    await lockFilesFirst(tx, lineImageFiles(parsed.lines));
    // Nur ein neuer Kunde wird geprüft: ein Kontakt, der inzwischen kein Kunde mehr ist, bleibt am Angebot
    if (parsed.contactId !== draft.contactId) await checkCustomer(tx, parsed.contactId);
    // Die schon gewählte Person bleibt, auch wenn sie inzwischen deaktiviert ist; eine neue muss aktiv sein und zum Kunden gehören
    const personProblem = await contactPersonProblem(tx, parsed.contactId, parsed.contactPersonId, draft.contactPersonId);
    if (personProblem) throw new QuoteError(personProblem);
    // Vor dem Löschen: Ein Bild kann nur noch an diesen Positionen stehen
    const lines = await withKnownImages(tx, parsed.lines);
    const before = await tx.delete(schema.quoteLines).where(eq(schema.quoteLines.quoteId, id)).returning({ imageSha256: schema.quoteLines.imageSha256 });
    if (lines.length > 0) await tx.insert(schema.quoteLines).values(lineRows(id, { ...parsed, lines }));
    const bankverbindungId = await bankverbindungFuerEntwurf(tx, parsed.bankverbindungId, parsed.contactId, draft, (m) => new QuoteError(m));
    const letterheadProfileId = await markenprofilFuerEntwurf(tx, parsed.letterheadProfileId, parsed.contactId, draft, (m) => new QuoteError(m));
    const [updated] = await tx
      .update(schema.quotes)
      .set(draftValues(parsed, bankverbindungId, letterheadProfileId))
      .where(eq(schema.quotes.id, id))
      .returning();
    const kept = new Set(lineImageHashes(lines));
    const dropped = lineImageHashes(before).filter((sha256) => !kept.has(sha256));
    return { ...updated!, version: (await draftVersion(tx, "angebot", id))!, unused: await unusedFiles(tx, dropped) };
  });
  await removeFiles(unused);
  return saved;
}

export async function deleteQuoteDraft(actor: string, id: string): Promise<void> {
  const unused = await withActor(actor, async (tx) => {
    await lockDraft(tx, id);
    const lines = await tx.select({ imageSha256: schema.quoteLines.imageSha256 }).from(schema.quoteLines).where(eq(schema.quoteLines.quoteId, id));
    const files = [...(await quoteAttachmentFiles(tx, id)), ...lineImageHashes(lines)];
    // Anhänge und Positionen gehen mit dem Angebot (on delete cascade), ihre Dateien, sobald sie sonst niemand nutzt
    await tx.delete(schema.quotes).where(eq(schema.quotes.id, id));
    return unusedFiles(tx, files);
  });
  await removeFiles(unused);
}

/** Neues Angebot mit den Vorgaben aus den Firmendaten; `profil` ist sein Markenprofil (#245), null das Standardprofil */
export async function newQuoteDefaults(today: string, profil: string | null = null, q: typeof db | Tx = db) {
  // Standard-Textbausteine für Angebote (#1494): Kopftext als Einleitung, Fußtext als Hinweis
  const [company, standard] = await Promise.all([loadCompany(q), standardTexte("angebot", profil, q)]);
  return {
    contactId: null,
    issueDate: today,
    validUntil: addDays(today, QUOTE_VALID_DAYS),
    serviceFrom: null,
    serviceTo: null,
    intro: standard.kopf,
    note: standard.fuss,
    taxTreatment: (company.kleinunternehmer ? "kleinunternehmer" : "regulaer") as TaxTreatment,
    exemptionReason: "",
    priceMode: "netto" as PriceMode,
    groupedNumbering: false,
    deliveryAddress: null,
    language: "de" as const,
    currency: "EUR",
    lines: [{ description: "", quantity: 1000, unit: "Std." as UnitLabel, unitPrice: 0, taxRate: (company.kleinunternehmer ? 0 : 1900) as 1900 | 0 }],
    discount: null,
    paymentPlan: [],
    paymentPlanInConfirmation: false,
  } satisfies QuoteDraftInput;
}
