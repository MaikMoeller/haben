import { invoicePaymentList } from "./invoice-payment-history.ts";
import { UserError } from "../../errors.ts";
import {
  addDays,
  belegartWorte,
  type Cents,
  DEFAULT_INTEREST_MARKUP,
  DUNNING_LEVELS,
  dunningAmounts,
  type DunningLevel,
  type InvoiceDocumentType,
  letterheadDesignInputSchema,
  MAX_DUNNING_FEE,
  mahnText,
  inCents,
} from "@haben/core";
import {
  buildDunningDraftPdf,
  buildDunningPdf,
  companyFilename,
  type DraftPdf,
  type DunningDocument,
  dunningDraftPdfData,
  dunningSheetText,
} from "@haben/dokumente";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { formatDate } from "../../../lib/format.ts";
import { zahlungslinkAus } from "./beleg-platzhalter.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { type DocumentPreview, renderPreview, withDesign } from "./document-preview.ts";
import { withCurrentBuyer, withCurrentSeller } from "./invoice-document.ts";
import { assertNotHeld, dunningHoldsFor } from "./dunning-hold.ts";
import { listInvoices } from "./invoices.ts";
import { earlierLevelReason, geltendeMahnungen, letzteStufe, nextLevel } from "./mahnstufe.ts";
import { importedDunnings } from "./mahnung-altbestand.ts";
import { mahnTexte } from "./mahnung-texte.ts";
import { faelligeForderung, type Forderung, mitRaten, planAus } from "./ratenzahlung.ts";
import { gestaltungFuerEditor, loadCompany, loadLetterhead, markenprofilFuerBeleg, withCustomLayout } from "../stammdaten/index.ts";
import { generatedPdf, storeGeneratedPdf } from "../../erzeugtes-pdf.ts";

export class DunningError extends UserError {}

const FACTORING_DUNNING_PROBLEM = "Für abgetretene Forderungen erstellt Haben keine Mahnungen.";

/** Summe oder Kunde sind nicht mehr die bestätigten, etwa nach einer Teilzahlung; das Formular fragt dann mit den neuen erneut nach */
export class DunningChangedError extends DunningError {}

export type Dunning = Omit<typeof schema.dunnings.$inferSelect, "pdf">;

const dunningColumns = {
  id: schema.dunnings.id,
  invoiceId: schema.dunnings.invoiceId,
  level: schema.dunnings.level,
  date: schema.dunnings.date,
  dueDate: schema.dunnings.dueDate,
  open: schema.dunnings.open,
  fee: schema.dunnings.fee,
  flatFee: schema.dunnings.flatFee,
  interest: schema.dunnings.interest,
  interestRate: schema.dunnings.interestRate,
  interestDays: schema.dunnings.interestDays,
  total: schema.dunnings.total,
  intro: schema.dunnings.intro,
  closing: schema.dunnings.closing,
  pdfSha256: schema.dunnings.pdfSha256,
  prepared: schema.dunnings.prepared,
  createdAt: schema.dunnings.createdAt,
};

/** Mahnungen der Rechnungen, neueste zuerst */
export async function dunningsFor(invoiceIds: string[], q: Db | Tx = db): Promise<Dunning[]> {
  if (invoiceIds.length === 0) return [];
  return q
    .select(dunningColumns)
    .from(schema.dunnings)
    .where(inArray(schema.dunnings.invoiceId, invoiceIds))
    .orderBy(desc(schema.dunnings.date), desc(schema.dunnings.createdAt));
}

/**
 * Überfällige Rechnungen mit ihrer letzten Mahnung. „Frist läuft“, solange die Frist der letzten
 * Mahnung noch nicht abgelaufen ist.
 */
export async function overdueInvoices(today: string) {
  const overdue = owed(await listInvoices(today)).flatMap((i) => {
    const faellig = faelligeForderung(i, today);
    return i.listStatus === "ueberfaellig" && faellig.betrag > 0 ? [{ ...i, faellig }] : [];
  });
  const ids = overdue.map((i) => i.id);
  const [dunnings, imported, holds] = await Promise.all([dunningsFor(ids), importedDunnings(ids), dunningHoldsFor(ids, today)]);
  return overdue.map((invoice) => {
    const { last, hoechste, before } = letzteStufe(invoice, dunnings, imported);
    return {
      ...invoice,
      lastDunning: last ?? null,
      // Angezeigt, solange Haben selbst noch nicht gemahnt hat; die Stufe zählt immer
      importedDunning: last ? null : (before ?? null),
      nextLevel: nextLevel(hoechste, before),
      waiting: Boolean(last ? last.dueDate >= today : before?.dueDate && before.dueDate >= today),
      /** Vom Mahnen ausgenommen: bleibt offen und überfällig, lässt sich bis dahin aber nicht mahnen (#4051) */
      hold: holds.get(invoice.id) ?? null,
    };
  });
}

/**
 * Was der Kunde je Rechnung schuldet: deren offener Betrag abzüglich der noch offenen Korrekturen (Gutschriften).
 * In der Rechnungsliste stehen beide getrennt, gemahnt wird nur der Rest.
 *
 * Die Minderung bleibt hier und wandert nicht in die Anzeige der Liste: Eine festgeschriebene Kundenkorrektur mindert
 * die Forderung, auch bevor jemand sie mit der Rechnung verrechnet; verrechnet wird nur, was ohne Bankumsatz
 * ausgeglichen werden soll. Eine verrechnete Korrektur steht selbst auf 0 und zählt deshalb nicht doppelt (#877,
 * `rechnungen.review.test.ts` und `offene-posten.test.ts` halten das fest).
 */
function owed(list: Awaited<ReturnType<typeof listInvoices>>) {
  return list.map((invoice) => {
    if (invoice.kind !== "rechnung") return invoice;
    const corrections = list.filter((c) => c.kind === "korrektur" && c.correctsId === invoice.id);
    const open = invoice.open + corrections.reduce((sum, c) => sum + c.open, 0);
    // Die offene Korrektur zählt auch bei den Raten wie eine Zahlung und deckt die ersten
    return { ...invoice, open, ...(invoice.raten && mitRaten(invoice.raten.faelligLautRechnung, planAus(invoice.raten), open)) };
  });
}

/** Festgeschriebene Rechnung mit dem, was der Kunde schuldet; undefined, wenn es keine mit dieser Id gibt */
export async function finalInvoice(invoiceId: string, today: string, q: Db | Tx = db) {
  const invoice = owed(await listInvoices(today, undefined, q)).find((i) => i.id === invoiceId);
  return invoice?.status === "final" ? invoice : undefined;
}

/** Ist die heutige Forderung schon gemahnt? Bei einer Ratenzahlung (#4065) beginnt die nächste verpasste Rate von vorn */
export async function schonGemahnt(invoiceId: string, dunnings: readonly Dunning[], today: string): Promise<boolean> {
  const invoice = dunnings.length > 0 ? await finalInvoice(invoiceId, today) : undefined;
  return invoice !== undefined && geltendeMahnungen(invoice, dunnings).length > 0;
}

export function assertOpen<T extends { kind: string; open: number; abgetreten: boolean; documentType: InvoiceDocumentType | null }>(invoice: T): T {
  if (invoice.abgetreten) throw new DunningError(FACTORING_DUNNING_PROBLEM);
  if (invoice.kind !== "rechnung" || invoice.open <= 0) throw new DunningError(`Für diese ${belegartWorte(invoice.documentType).wort} ist nichts offen.`);
  return invoice;
}

async function openInvoice(invoiceId: string, today: string, q: Db | Tx = db) {
  const invoice = await finalInvoice(invoiceId, today, q);
  if (!invoice) throw new DunningError("Rechnung nicht gefunden.");
  assertOpen(invoice);
  await assertNotHeld(invoice, today, q);
  return invoice;
}

/** Der Betrag der Mahnung; ein Fachfehler, solange nichts davon überfällig ist */
export function zuMahnen(invoice: Parameters<typeof faelligeForderung>[0] & { documentType: InvoiceDocumentType | null }, today: string): Forderung {
  const forderung = faelligeForderung(invoice, today);
  if (forderung.betrag > 0) return forderung;
  throw new DunningError(
    invoice.raten
      ? `Die nächste Rate ist erst am ${formatDate(invoice.dueDate)} fällig.`
      : `Die ${belegartWorte(invoice.documentType).wort} ist noch nicht fällig.`,
  );
}

/**
 * Vorschlag für eine neue Mahnung: nächste Stufe, Frist, Gebühr und Texte aus den Einstellungen. null, wenn es die
 * Rechnung nicht gibt: Die Mahnungsseite zeigt dann 404 wie jede Detailseite.
 */
export async function dunningDraft(invoiceId: string, today: string) {
  const found = await finalInvoice(invoiceId, today);
  if (!found) return null;
  const invoice = assertOpen(found);
  await assertNotHeld(invoice, today);
  const forderung = invoice.raten ? zuMahnen(invoice, today) : { betrag: invoice.open, seit: invoice.dueDate, raten: null };
  const profil = await profilDerRechnung(invoiceId);
  const [{ dunning }, dunnings, imported, gestaltung, [beleg]] = await Promise.all([
    loadCompany(),
    dunningsFor([invoiceId]),
    importedDunnings([invoiceId]),
    gestaltungFuerEditor(profil),
    db.select({ buyer: schema.invoices.buyer, contactId: schema.invoices.contactId }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId)),
  ]);
  const { hoechste, before } = letzteStufe(invoice, dunnings, imported);
  const level = nextLevel(hoechste, before);
  return {
    invoice: {
      id: invoice.id,
      number: invoice.number!,
      documentType: invoice.documentType,
      issueDate: invoice.issueDate,
      dueDate: forderung.seit,
      // Der Empfänger wie auf dem Blatt: der Kontakt von heute, nicht der auf der Rechnung
      customer: beleg?.buyer ? (await withCurrentBuyer(db, beleg.buyer, beleg.contactId)).name : invoice.customer,
      ansprechpartner: beleg?.buyer?.ansprechpartner?.name ?? "",
      kundennummer: beleg?.buyer?.kundennummer ?? "",
      open: forderung.betrag,
      raten: forderung.raten,
    },
    level,
    earlierLevelReason: earlierLevelReason(hoechste, before, invoice.documentType),
    date: today,
    dueDate: addDays(today, dunning.deadlineDays),
    fee: dunning.fees[String(level) as "1" | "2" | "3"] ?? 0,
    baseRate: dunning.baseRate,
    texts: await mahnTexte(profil, invoice.documentType, forderung.raten?.length),
    /** Für Vorschau und Gestaltung, wie im Rechnungseditor: die des Markenprofils der Rechnung (#245) */
    ...gestaltung,
    profil,
  };
}

export const dunningInputSchema = z.object({
  invoiceId: z.uuid(),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  dueDate: z.iso.date(),
  fee: inCents(z.number().int().min(0).max(MAX_DUNNING_FEE)),
  flatFee: z.boolean(),
  /** Verzugszinsen: Aufschlag auf den Basiszinssatz nach Kundenart, null = keine */
  interest: z.enum(["geschaeftskunde", "verbraucher"]).nullable(),
  intro: z.string().trim().min(1).max(2000),
  closing: z.string().trim().max(2000),
});

export type DunningInput = z.infer<typeof dunningInputSchema>;

/**
 * Stand des Formulars für die Vorschau: Beim Tippen ist manches noch unfertig (Frist leer oder vorbei, Einleitung leer);
 * das Blatt zeigt es trotzdem, die Prüfung kommt beim Erstellen. Die Gebühr prüft es wie Entwurf und Erstellen
 */
export const dunningPreviewSchema = dunningInputSchema.extend({
  dueDate: z.iso.date().or(z.literal("")),
  intro: z.string().max(2000),
  closing: z.string().max(2000),
  design: letterheadDesignInputSchema,
});

export type DunningPreviewInput = z.input<typeof dunningPreviewSchema>;

/** Prüfungen vor jeder Mahnung, auch vor dem Entwurf: offen, fällig, Frist in der Zukunft, Basiszins für Zinsen; die Vorschau lässt die Frist offen */
export async function checkedInput(input: DunningInput, today: string, preview = false) {
  const listed = await openInvoice(input.invoiceId, today);
  zuMahnen(listed, today);
  if (!preview && input.dueDate <= today) throw new DunningError("Die neue Zahlungsfrist muss in der Zukunft liegen.");
  const company = await loadCompany();
  if (input.interest && company.dunning.baseRate === null) {
    throw new DunningError("Für Verzugszinsen bitte zuerst den Basiszinssatz in den Einstellungen eintragen.");
  }
  return { listed, company, preview, letterhead: await loadLetterhead(db, await profilDerRechnung(input.invoiceId)) };
}

/** Markenprofil der Rechnung (#245): Die Mahnung erscheint in deren Gestaltung, mit deren Logo und Kontaktangaben */
export async function profilDerRechnung(invoiceId: string, q: Db | Tx = db): Promise<string | null> {
  const [row] = await q.select({ seller: schema.invoices.seller }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  // Gibt es das Profil nicht mehr, gilt das Standardprofil: Gestaltung und Logo der Mahnung gehen dann dorthin
  return (await markenprofilFuerBeleg(q, row?.seller?.profil?.id))?.id ?? null;
}

/**
 * Inhalt der Mahnung zum heutigen Stand. Mit `lock` sperrt sie die Rechnung und liest offenen Betrag und letzte Mahnung
 * erst danach: Zwei gleichzeitige Mahnungen derselben Stufe sind so ausgeschlossen, und eine gerade gebuchte Zahlung
 * zählt mit. Der Entwurf liest nur.
 */
async function dunningDocument(
  q: Db | Tx,
  input: DunningInput,
  today: string,
  { listed: listedBefore, company, preview, letterhead }: Awaited<ReturnType<typeof checkedInput>>,
  lock: boolean,
): Promise<DunningDocument> {
  const query = q.select().from(schema.invoices).where(eq(schema.invoices.id, input.invoiceId));
  const [invoice] = await (lock ? query.for("update") : query);
  if (!invoice?.seller || !invoice.buyer || !invoice.number) throw new DunningError("Rechnung nicht gefunden.");
  if (invoice.factoring) throw new DunningError(FACTORING_DUNNING_PROBLEM);
  // Offen ist der Euro-Betrag aus dem Kurs der Rechnung; der Kunde schuldet aber die Fremdwährung
  if (invoice.currency !== "EUR") throw new DunningError(`Mahnungen für Rechnungen in ${invoice.currency} erstellt Haben nicht; bitte selbst mahnen.`);
  const listed = lock ? await openInvoice(invoice.id, today, q) : listedBefore;
  const forderung = zuMahnen(listed, today);
  const { hoechste, before } = letzteStufe(listed, await dunningsFor([invoice.id], q), await importedDunnings([invoice.id], q));
  // Unter der nächsten Stufe liegt nur etwas, wenn schon gemahnt ist: Dann gibt es den Grund
  if (input.level < nextLevel(hoechste, before)) throw new DunningError(earlierLevelReason(hoechste, before, invoice.documentType)!);
  const werte = { ansprechpartner: invoice.buyer.ansprechpartner?.name ?? "", kundennummer: invoice.buyer.kundennummer ?? "" };
  const intro = mahnText(input.intro, werte);
  if (!preview && !intro.trim()) throw new DunningError("Trag eine Einleitung ein.");
  return {
    ...letterhead,
    level: input.level,
    date: today,
    dueDate: input.dueDate,
    seller: withCurrentSeller(invoice.seller, company),
    buyer: await withCurrentBuyer(q, invoice.buyer, invoice.contactId),
    // Gemahnt wird erst nach der Fälligkeit, also nach jeder Skontofrist: dann gilt der volle Betrag
    invoice: {
      number: invoice.number,
      issueDate: invoice.issueDate,
      dueDate: forderung.seit,
      skontoExpired: invoice.skonto.length > 0,
      gross: invoice.gross,
      documentType: invoice.documentType,
    },
    ...(forderung.raten ? { raten: forderung.raten } : {}),
    payments: await invoicePaymentList(invoice.id, q),
    amounts: dunningAmounts({
      open: forderung.betrag,
      dueDate: forderung.seit,
      ...(forderung.raten ? { raten: forderung.raten } : {}),
      date: today,
      fee: input.fee,
      flatFee: input.flatFee,
      interestRate: input.interest ? company.dunning.baseRate! + DEFAULT_INTEREST_MARKUP[input.interest] : null,
    }),
    ...zahlungslinkAus(company),
    intro,
    closing: mahnText(input.closing, werte),
  };
}

/**
 * Mahnung als Entwurfs-PDF (Issue #342) mit denselben Prüfungen und Beträgen wie beim Erstellen, aber ohne sie zu
 * speichern: Die Mahnstufe bleibt frei, nichts wird versendet
 */
export async function dunningDraftPdf(input: DunningInput, today: string): Promise<DraftPdf> {
  const checked = await checkedInput(input, today);
  const doc = await dunningDocument(db, input, today, checked, false);
  return withCustomLayout("mahnung", doc, (letterhead) => buildDunningDraftPdf({ ...doc, ...letterhead }));
}

/** Blatt der Mahnung aus dem Formular, wie beim Entwurf, aber ohne „ENTWURF“ und als Bild; gespeichert wird nichts */
export async function dunningPreview(input: z.output<typeof dunningPreviewSchema>, today: string): Promise<DocumentPreview> {
  const { design, ...rest } = input;
  const form = { ...rest, dueDate: rest.dueDate || today };
  const checked = await checkedInput(form, today, true);
  const letterhead = withDesign(checked.letterhead, design);
  const doc = await dunningDocument(db, form, today, { ...checked, letterhead }, false);
  // Statt der QR-Codes Platzhalter, damit niemand eine Vorschau bezahlt; Mahnungen sind deutsch
  const { draft: _noMark, ...sheet } = dunningDraftPdfData(doc);
  return renderPreview("mahnung", "mahnung.typ", sheet, letterhead, () => dunningSheetText(sheet), design.layoutOptions);
}

/**
 * `confirmed`: Summe und, wo gezeigt, Name des Kunden, wie bestätigt; weichen sie ab, entsteht keine Mahnung.
 * `prepared`: von Haben vorbereitet und gesammelt freigegeben (zahlungserinnerung.ts)
 */
export type InsertOptions = { confirmed?: { total: Cents; customer?: string }; prepared?: boolean };

/** Speichert die Mahnung mit PDF zum Stand unter der Sperre der Rechnung (dunningDocument) */
export async function insertDunning(
  tx: Tx,
  input: DunningInput,
  today: string,
  checked: Awaited<ReturnType<typeof checkedInput>>,
  { confirmed, prepared = false }: InsertOptions = {},
): Promise<Dunning> {
  const doc = await dunningDocument(tx, input, today, checked, true);
  if (confirmed && (doc.amounts.total !== confirmed.total || (confirmed.customer ?? doc.buyer.name) !== doc.buyer.name)) {
    throw new DunningChangedError("Kunde oder Betrag haben sich geändert. Lade die Seite neu.");
  }
  const pdf = await withCustomLayout("mahnung", doc, (letterhead) => buildDunningPdf({ ...doc, ...letterhead }), tx);
  const pdfSha256 = await storeGeneratedPdf(tx, pdf);
  const [created] = await tx
    .insert(schema.dunnings)
    .values({
      invoiceId: input.invoiceId,
      level: input.level,
      date: today,
      dueDate: input.dueDate,
      ...doc.amounts,
      intro: doc.intro,
      closing: doc.closing,
      pdfSha256,
      prepared,
    })
    .returning(dunningColumns);
  return created!;
}

/** Erstellt die Mahnung mit PDF zum heutigen Stand; weichen Summe oder Kundenname von `confirmed` ab, speichert sie nichts */
export async function createDunning(actor: string, input: DunningInput, today: string, confirmed?: { total: Cents; customer: string }): Promise<Dunning> {
  const checked = await checkedInput(input, today);
  return withActor(actor, (tx) => insertDunning(tx, input, today, checked, confirmed ? { confirmed } : {}));
}

/** Dateiname der Mahnung, die Nummer bereinigt (#3491), der Betrieb hinten (#2535): Zahlungserinnerung-RE-2026-0042-Muster-GmbH.pdf */
export const dunningFilename = (level: DunningLevel, number: string, company: string) =>
  companyFilename(`${DUNNING_LEVELS[level].title}-${number}`, company, "pdf");

export async function loadDunningPdf(id: string) {
  const [row] = await db
    .select({ pdf: schema.dunnings.pdf, sha256: schema.dunnings.pdfSha256, level: schema.dunnings.level, number: schema.invoices.number })
    .from(schema.dunnings)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.dunnings.invoiceId))
    .where(eq(schema.dunnings.id, id));
  if (!row) return null;
  // Die Mahnung nennt den Betrieb vom Tag ihrer Erstellung und speichert ihn nicht einzeln; der heutige Name kommt ihm am nächsten
  const company = await loadCompany();
  return {
    pdf: (await generatedPdf(row.pdf, row.sha256))!,
    filename: dunningFilename(row.level as DunningLevel, row.number!, company.name),
  };
}
