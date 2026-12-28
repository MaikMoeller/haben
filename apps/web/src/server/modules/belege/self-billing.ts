import { isDeepStrictEqual } from "node:util";
import {
  addDays,
  aktiveBankverbindungen,
  arbeitsanteilProblem,
  computeInvoice,
  DIREKT_AUSGABE_KATEGORIEN,
  formatDocumentNumber,
  isValidIban,
  kalenderjahr,
  lineDiscountProblem,
  sitzImInland,
  sphaerenAktiv,
  UNITS,
} from "@haben/core";
import { buildEInvoice, companyFilename, type InvoiceDocument, type Seller, validateForFormat } from "@haben/dokumente";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { land } from "../../../lib/land.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { storeGeneratedPdf } from "../../erzeugtes-pdf.ts";
import { buyerFrom, draftSeller, enteredLines, invoiceDraftLineSchema } from "../rechnungen/index.ts";
import {
  type Company,
  type Contact,
  contactRoleProblem,
  loadCompany,
  loadLetterhead,
  loadUnitCodes,
  sellerIssues,
  withCustomLayout,
} from "../stammdaten/index.ts";
import { bookDocumentIn } from "./beleg-buchen.ts";
import { updateDocumentIn } from "./beleg-speichern.ts";
import { loadPositionen } from "./positionen.ts";

/*
 * Gutschrift nach § 14 Abs. 2 Satz 5 UStG (#1208): Der Leistungsempfänger schreibt die Rechnung des Leistenden. Festgeschrieben
 * wird in einem Schritt, ohne Entwurf: Nummer, ZUGFeRD-PDF und der gebuchte Beleg mit dieser Datei. Buchung, offener Posten,
 * Bankabgleich, DATEV und Storno sind damit die eines Eingangsbelegs.
 */

export class SelfBillingError extends UserError {}

/** Eigener Nummernkreis je Jahr (§ 14 Abs. 4 Satz 1 Nr. 4 UStG); das Format ist noch nicht einstellbar */
export const SELF_BILLING_NUMBER_FORMAT = "GS-{JJJJ}-{NNN}";

export const selfBillingInputSchema = z.strictObject({
  contactId: z.uuid(),
  /** Steuernummer des Leistenden; steht nicht am Kontakt */
  supplierTaxNumber: z
    .string()
    .trim()
    .max(20, "Steuernummer höchstens 20 Zeichen")
    .refine((value) => value === "" || /^\d{10,13}$/.test(value.replace(/[\s/-]/g, "")), "Die Steuernummer hat 10 bis 13 Ziffern"),
  /** Der Leistende ist Kleinunternehmer (§ 19 UStG) */
  supplierSmallBusiness: z.boolean(),
  serviceFrom: z.iso.date().nullable(),
  serviceTo: z.iso.date(),
  paymentTermDays: z.int().min(0).max(365),
  // Wie beim direkten Buchen: ohne Anlage, Bewirtung und Geschenke, die am Beleg eigene Angaben brauchen
  category: z.enum(DIREKT_AUSGABE_KATEGORIEN),
  priceMode: z.enum(["netto", "brutto"]),
  intro: z.string().trim().max(2000),
  note: z.string().trim().max(2000),
  lines: z
    .array(invoiceDraftLineSchema.omit({ kost1Id: true, kost2Id: true }).strict())
    .min(1, "Mindestens eine Position eintragen.")
    .max(200),
});
type SelfBillingInput = z.output<typeof selfBillingInputSchema>;

function checkInput(input: SelfBillingInput, today: string) {
  if (input.serviceFrom && input.serviceFrom > input.serviceTo) throw new SelfBillingError("Der Leistungszeitraum endet vor seinem Beginn.");
  // Über Anzahlungen müsste der Beleg anders aussehen (§ 14 Abs. 5 UStG)
  if (input.serviceTo > today) throw new SelfBillingError("Die Leistung muss ausgeführt sein: „Leistung bis“ darf nicht in der Zukunft liegen.");
  for (const [index, line] of input.lines.entries()) {
    const problem = lineDiscountProblem(line) ?? arbeitsanteilProblem(line);
    if (problem) throw new SelfBillingError(`Position ${index + 1}: ${problem}.`);
    if (!input.supplierSmallBusiness && line.taxRate === 0) {
      throw new SelfBillingError(`Position ${index + 1}: 0 % gibt es hier nur, wenn der Lieferant Kleinunternehmer ist.`);
    }
  }
}

/** Die eigene Nummer des Lieferanten vom BZSt (§ 14 Abs. 4 Satz 1 Nr. 2 UStG), eine ausländische zählt nicht */
const domesticVatId = (contact: Contact) => (land.eigeneUstId.muster.test(contact.ustId) ? contact.ustId : "");

/** Dahin überweist Haben: die bevorzugte Bankverbindung (#915), fehlt, wenn keine aktiv ist */
const preferredAccount = (contact: Contact) => aktiveBankverbindungen(contact).find((account) => account.bevorzugt);

/** Was am Kontakt eine Gutschrift verhindert; das Formular zeigt es gleich bei der Wahl */
function supplierProblem(contact: Contact): string | null {
  // Im Ausland schuldet der Leistungsempfänger die Steuer (§ 13b UStG), das weist dieser Beleg nicht aus
  if (contact.land !== land.inland || contact.vatTerritory) return `Gutschriften gehen bisher nur an Lieferanten mit Sitz ${sitzImInland(land.inland)}.`;
  // Nur ein Unternehmer kann mit Gutschrift abgerechnet werden (§ 14 Abs. 2 Satz 5 UStG)
  if (contact.kundenart === "privatperson") return "Der Kontakt ist als Privatperson angelegt, eine Gutschrift geht nur an Unternehmer.";
  const { strasse, plz, ort, email } = buyerFrom(contact);
  const account = preferredAccount(contact);
  const missing = [...(!strasse || !plz || !ort ? ["vollständige Anschrift"] : []), ...(!email ? ["E-Mail-Adresse"] : []), ...(!account ? ["IBAN"] : [])];
  if (missing.length > 0) return `Am Kontakt fehlt: ${missing.join(", ")}.`;
  // Ein alter Stand kann eine falsche haben; auf der Gutschrift ließe sie sich nicht mehr ändern
  return isValidIban(account!.iban) ? null : "Die IBAN am Kontakt ist ungültig.";
}

/** supplierProblem je Lieferant der Auswahl, nur wo es eines gibt */
export async function selfBillingSupplierProblems(): Promise<Record<string, string>> {
  const { contacts } = schema;
  const rows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.isSupplier, true), isNull(contacts.archivedAt)));
  return Object.fromEntries(
    rows.flatMap((contact) => {
      const problem = supplierProblem(contact);
      return problem ? [[contact.id, problem]] : [];
    }),
  );
}

/** Der Lieferant aus dem Kontakt als Leistender, mit allem, was der Beleg nennen muss (§ 14 Abs. 4 Satz 1 Nr. 1 und 2 UStG) */
async function supplierFrom(tx: Tx, input: SelfBillingInput): Promise<Seller> {
  const roleProblem = await contactRoleProblem(tx, input.contactId, "lieferant", "Lieferant nicht gefunden.");
  if (roleProblem) throw new SelfBillingError(roleProblem);
  const [contact] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, input.contactId));
  const problem = supplierProblem(contact!);
  if (problem) throw new SelfBillingError(problem);
  const ustId = domesticVatId(contact!);
  if (!input.supplierTaxNumber && !ustId) throw new SelfBillingError("Steuernummer oder USt-IdNr. des Lieferanten fehlt.");
  const { name, adresszusatz, strasse, plz, ort, email } = buyerFrom(contact!);
  const { iban, bic, kontoinhaber } = preferredAccount(contact!)!;
  return {
    name,
    ...(adresszusatz ? { adresszusatz } : {}),
    strasse,
    plz,
    ort,
    land: contact!.land,
    email: email!,
    ...(input.supplierTaxNumber ? { steuernummer: input.supplierTaxNumber } : {}),
    ...(ustId ? { ustId } : {}),
    iban,
    ...(bic ? { bic } : {}),
    ...(kontoinhaber ? { kontoinhaber } : {}),
  };
}

/** Positionen und Summen der Eingabe */
function enteredPositions(input: SelfBillingInput) {
  // Beim Kleinunternehmer ist jeder ausgewiesene Steuerbetrag einer zu viel (§ 14c UStG); ohne Steuer sind brutto und netto gleich
  const entered = input.supplierSmallBusiness ? input.lines.map((line) => ({ ...line, taxRate: 0 as const })) : input.lines;
  const priceMode = input.supplierSmallBusiness ? "netto" : input.priceMode;
  const { totals, lineNets } = computeInvoice(entered, priceMode);
  return { priceMode, totals, lines: enteredLines(entered, lineNets) };
}

async function documentFrom(tx: Tx, company: Company, input: SelfBillingInput, issueDate: string): Promise<Omit<InvoiceDocument, "number">> {
  const seller = await supplierFrom(tx, input);
  const customUnits = await loadUnitCodes(tx);
  const unknown = input.lines.find((line) => !Object.hasOwn(UNITS, line.unit) && !Object.hasOwn(customUnits, line.unit));
  if (unknown) throw new SelfBillingError(`Unbekannte Einheit „${unknown.unit}“. Unter Einstellungen › Stammdaten › Einheiten anlegen.`);
  const { priceMode, totals, lines } = enteredPositions(input);
  if (totals.gross <= 0) throw new SelfBillingError("Der Betrag der Gutschrift muss über 0 liegen.");
  const issuer = await draftSeller(tx, company, { bankverbindungId: null });
  return {
    kind: "rechnung",
    format: "zugferd",
    issueDate,
    dueDate: addDays(issueDate, input.paymentTermDays),
    paymentTermDays: input.paymentTermDays,
    serviceFrom: input.serviceFrom ?? input.serviceTo,
    serviceTo: input.serviceTo,
    currency: "EUR",
    seller,
    selfBilledBy: issuer,
    buyer: {
      name: issuer.name,
      ...(issuer.adresszusatz ? { adresszusatz: issuer.adresszusatz } : {}),
      strasse: issuer.strasse,
      plz: issuer.plz,
      ort: issuer.ort,
      land: issuer.land,
      email: issuer.email,
      ...(issuer.ustId ? { ustId: issuer.ustId } : {}),
    },
    lines: lines.map((line) => {
      const unitCode = Object.hasOwn(UNITS, line.unit) ? undefined : customUnits[line.unit];
      return unitCode ? { ...line, unitCode } : line;
    }),
    totals,
    ...(priceMode === "brutto" ? { priceMode } : {}),
    ...(input.supplierSmallBusiness ? { taxTreatment: "kleinunternehmer" as const } : {}),
    ...(input.intro ? { intro: input.intro } : {}),
    ...(input.note ? { note: input.note } : {}),
  };
}

/** Unter der Sperre aus createSelfBilling gelesen: Die Tabelle ist nur anhängbar, der höchste Zähler also der letzte */
async function nextNumber(tx: Tx, issueDate: string) {
  const table = schema.selfBillings;
  const numberYear = kalenderjahr(issueDate);
  const [last] = await tx
    .select({ counter: table.numberCounter })
    .from(table)
    .where(eq(table.numberYear, numberYear))
    .orderBy(desc(table.numberCounter))
    .limit(1);
  const numberCounter = (last?.counter ?? 0) + 1;
  return { number: formatDocumentNumber(SELF_BILLING_NUMBER_FORMAT, issueDate, numberCounter), numberYear, numberCounter };
}

/** Der Beleg zur Gutschrift, gleich gebucht: je Steuersatz eine Position mit Betrag und Steuer der Gutschrift */
async function bookAsDocument(tx: Tx, doc: InvoiceDocument, input: SelfBillingInput, pdf: Uint8Array): Promise<string> {
  const filename = companyFilename(`Gutschrift-${doc.number}`, doc.selfBilledBy!.name, "pdf");
  // Die IBAN steht wie bei einer gelesenen E-Rechnung in extraction: Ändert sich die am Kontakt, warnt die Überweisung (#410)
  const sha256 = await storeGeneratedPdf(tx, pdf);
  const [created] = await tx
    .insert(schema.documents)
    .values({ sha256, filename, mimeType: "application/pdf", size: pdf.byteLength, extractedBy: "zugferd", extraction: { iban: doc.seller.iban } })
    .returning({ id: schema.documents.id });
  const { taxes } = doc.totals;
  await updateDocumentIn(tx, created!.id, {
    supplierName: doc.seller.name,
    supplierUstId: doc.seller.ustId ?? "",
    supplierContactId: input.contactId,
    invoiceNumber: doc.number,
    documentDate: doc.issueDate,
    dueDate: doc.dueDate,
    serviceFrom: doc.serviceFrom ?? null,
    serviceTo: doc.serviceTo ?? null,
    payment: "bank",
    note: "",
    statedGross: doc.totals.gross,
    positions: taxes.map((tax) => ({ category: input.category, taxRate: tax.rate, net: tax.base })),
    amounts: taxes.map((tax) => ({ taxRate: tax.rate, net: tax.base, tax: tax.tax })),
  });
  await bookDocumentIn(tx, created!.id);
  return created!.id;
}

/** Wie JSONB es speichert: Aus -0, etwa der gerundeten Steuer eines kleinen Abzugs, wird 0 */
const asStored = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * Die schon festgeschriebene Gutschrift einer wiederholten Anfrage. Mit geänderten Angaben darf sie nicht wie erledigt aussehen.
 * Verglichen wird die Eingabe, nicht ein neu gebauter Beleg: Kontakt und Firma dürfen sich seitdem geändert haben
 */
async function repeatedRequest(tx: Tx, id: string, input: SelfBillingInput) {
  const { selfBillings, documents } = schema;
  const [existing] = await tx
    .select({ number: selfBillings.number, documentId: selfBillings.documentId, stored: selfBillings.document, contactId: documents.supplierContactId })
    .from(selfBillings)
    .innerJoin(documents, eq(documents.id, selfBillings.documentId))
    .where(eq(selfBillings.id, id));
  if (!existing) return null;
  const { number, documentId, stored } = existing;
  const { totals, lines } = enteredPositions(input);
  const [position] = await loadPositionen(documentId, tx);
  const same = isDeepStrictEqual(
    [
      existing.contactId,
      position?.category,
      stored.seller.steuernummer ?? "",
      stored.taxTreatment === "kleinunternehmer",
      stored.serviceFrom,
      stored.serviceTo,
      stored.paymentTermDays,
      stored.intro ?? "",
      stored.note ?? "",
      stored.totals,
      stored.lines.map(({ unitCode: _unitCode, ...line }) => line),
    ],
    [
      input.contactId,
      input.category,
      input.supplierTaxNumber,
      input.supplierSmallBusiness,
      input.serviceFrom ?? input.serviceTo,
      input.serviceTo,
      input.paymentTermDays,
      input.intro,
      input.note,
      asStored(totals),
      asStored(lines),
    ],
  );
  if (!same) throw new SelfBillingError(`Die Gutschrift ist schon als ${number} festgeschrieben, mit den Angaben davor. Du findest sie unter Belege.`);
  return { number, documentId };
}

/** Schreibt die Gutschrift fest; `id` kommt vom Formular, eine wiederholte Anfrage liefert dieselbe Gutschrift */
export async function createSelfBilling(actor: string, id: string, raw: z.input<typeof selfBillingInputSchema>, today: string) {
  const input = selfBillingInputSchema.parse(raw);
  checkInput(input, today);
  const table = schema.selfBillings;
  return withActor(actor, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.gutschriften'))`);
    const result = { number: table.number, documentId: table.documentId };
    const repeated = await repeatedRequest(tx, id, input);
    if (repeated) return repeated;
    const company = await loadCompany(tx);
    if (sphaerenAktiv(company))
      throw new SelfBillingError("Mit eingeschalteten Sphären schreibt Haben noch keine Gutschriften: Die Kostenstelle fehlt im Formular.");
    const issues = sellerIssues(company, false, false);
    if (issues.length > 0) throw new SelfBillingError(`Firmendaten: ${issues.join(" · ")}.`);
    const { number, ...counter } = await nextNumber(tx, today);
    const document: InvoiceDocument = { ...(await documentFrom(tx, company, input, today)), number };
    const problems = validateForFormat(document);
    if (problems.length > 0) throw new SelfBillingError(`${problems.join(". ")}.`);
    const letterhead = await loadLetterhead(tx, document.selfBilledBy!.profil?.id);
    const { pdf } = await withCustomLayout("rechnung", letterhead, (lh) => buildEInvoice({ ...document, ...lh }), tx);
    const documentId = await bookAsDocument(tx, document, input, pdf);
    const [created] = await tx
      .insert(table)
      .values({ id, number, ...counter, documentId, document })
      .returning(result);
    return created!;
  });
}

/** Steuernummer und Kleinunternehmer je Lieferant aus der letzten Gutschrift an ihn, zum Vorbelegen */
export async function lastSupplierTaxData(): Promise<Record<string, { taxNumber: string; smallBusiness: boolean }>> {
  const { selfBillings, documents } = schema;
  const rows = await db
    .selectDistinctOn([documents.supplierContactId], {
      contactId: documents.supplierContactId,
      taxNumber: sql<string>`coalesce(${selfBillings.document} #>> '{seller,steuernummer}', '')`,
      smallBusiness: sql<boolean>`coalesce(${selfBillings.document} ->> 'taxTreatment', '') = 'kleinunternehmer'`,
    })
    .from(selfBillings)
    .innerJoin(documents, eq(documents.id, selfBillings.documentId))
    .orderBy(documents.supplierContactId, desc(selfBillings.createdAt));
  return Object.fromEntries(rows.map(({ contactId, ...data }) => [contactId!, data]));
}
