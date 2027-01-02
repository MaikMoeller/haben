import { type Belegart, belegartWorte, ohneUnsichtbares } from "@haben/core";
import { codepunkte, type IncomingInvoice, readEInvoice, RenderProcessError, unprintableCharacter, zeichenName } from "@haben/dokumente";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type Db, db, schema, type Tx } from "../../db/index.ts";
import { LEERRAUM, ohneUnsichtbaresSql } from "../../db/unsichtbar-sql.ts";
import { listFonts } from "../stammdaten/index.ts";
import type { ForeignInvoiceProposal } from "./fremdrechnung.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { isCancellation } from "./fremdstorno-pruefung.ts";
import { InvoiceError } from "./invoice-error.ts";

/*
 * Zeichen in Rechnungen aus einem Fremdsystem, die erst später stören (#4418). Unsichtbare gehören nicht zur Nummer: Mit
 * U+200B dahinter gälte 2026-007 als frei, und die eigene 2026-007 ließe sich nicht mehr festschreiben. Was das Beleg-PDF
 * nicht setzen kann, stünde auf Storno und Korrektur nur als Ersatzzeichen; Haben nennt es deshalb vor dem Übernehmen.
 * Eigene Schriften (#1376) kennt die Probe nicht: Mit ihnen druckt ein eigenes Layout womöglich mehr, dann bleibt es beim Hinweis.
 */

/** Die Nummer, wie man sie liest: ohne unsichtbare Zeichen und Leerraum am Rand */
export const sichtbareNummer = (nummer: string) => ohneUnsichtbares(nummer).trim();

/** Trägt die Spalte eine der Nummern? Unsichtbare Zeichen zählen nicht, vor #4418 übernahm Haben Nummern mit ihnen */
export const nummerGleich = (spalte: AnyPgColumn, nummern: readonly string[]) =>
  inArray(sql`btrim(${ohneUnsichtbaresSql(spalte)}, ${LEERRAUM})`, nummern.map(sichtbareNummer));

/**
 * Nach einer zurückgenommenen Übernahme (#3969) ist die Nummer für eine neue aus dem Fremdsystem wieder frei, nach einem Storno
 * nicht. Im Umzug bleibt sie vergeben (`imUmzug`): Der Index der Nummer zählt nur Rechnungen aus dem Fremdsystem weiter.
 */
export async function nummerVergeben(q: Db | Tx, nummer: string, imUmzug = false): Promise<boolean> {
  const [rechnung] = await q
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(and(nummerGleich(schema.invoices.number, [nummer]), imUmzug ? undefined : invoiceNotWithdrawn(schema.invoices.id)))
    .limit(1);
  return rechnung !== undefined;
}

/** Genannte Rechnung (BT-25) mit ihrer Nummer, wie man sie liest, und der genauen aus der Datei */
export type Bezug = NonNullable<IncomingInvoice["precedingInvoices"]>[number] & { gelieferteNummer?: string };

/** Die E-Rechnung einer fremden Datei, ihre Nummer und die genannten Rechnungen (BT-1, BT-25) ohne unsichtbare Zeichen; `xml` bleibt */
export async function leseFremdeERechnung(file: { bytes: Uint8Array; filename: string; mimeType: string }) {
  const read = await readEInvoice(file);
  if (!read) return null;
  const { number, precedingInvoices } = read.invoice;
  const bezug = precedingInvoices?.map((ref): Bezug => ({ ...ref, number: sichtbareNummer(ref.number), gelieferteNummer: ref.number }));
  return { ...read, gelieferteNummer: number, invoice: { ...read.invoice, number: sichtbareNummer(number), ...(bezug ? { precedingInvoices: bezug } : {}) } };
}

/** So lang darf ein Kundenname höchstens sein, die Nummern sind kürzer; eine E-Rechnung von außen bringt beliebig viel mit */
const HOECHSTENS = 200;

/** Ob ein nicht druckbares Zeichen die Übernahme verhindert, statt nur als Hinweis zu erscheinen */
export const zeichenVerhindern = async (q: Db | Tx = db): Promise<boolean> => (await listFonts(q)).length === 0;

/** Endet der Render-Prozess bei der Probe, scheitert nur diese Rechnung, auch wenn mehrere auf einmal geprüft werden */
function nichtGeprueft(error: unknown): never {
  throw error instanceof RenderProcessError ? new InvoiceError(error.message, { cause: error }) : error;
}

/** „enthält das Zeichen …“, wenn das Beleg-PDF eines nicht setzen kann, sonst null */
export async function zeichenProblem(wert: string): Promise<string | null> {
  const anfang = [...wert.slice(0, 2 * HOECHSTENS)].slice(0, HOECHSTENS).join("");
  const zeichen = await unprintableCharacter(anfang).catch(nichtGeprueft);
  return zeichen === null ? null : `enthält das Zeichen ${zeichenName(zeichen)}, das Haben nicht drucken kann`;
}

type Angaben = { art: Belegart; number: string; buyerOrderReference: string; sellerOrderReference: string };

/** Je Feld, das auf Storno und Korrektur stünde, das erste nicht druckbare Zeichen und wo es sich ändern lässt */
export async function nichtDruckbar({ art, number, buyerOrderReference, sellerOrderReference }: Angaben, kunde: string): Promise<string[]> {
  const felder = [
    { name: `Die ${belegartWorte(art).nummer}`, wert: number, abhilfe: "ändere sie im Fremdsystem" },
    { name: "Die Bestellnummer", wert: buyerOrderReference, abhilfe: "ändere sie unter „Bankabgleich“" },
    { name: "Die Auftragsnummer", wert: sellerOrderReference, abhilfe: "ändere sie unter „Bankabgleich“" },
    { name: "Der Kundenname", wert: kunde, abhilfe: "ändere ihn am Kunden" },
  ];
  const probleme = await Promise.all(
    felder.map(async ({ name, wert, abhilfe }) => {
      const problem = await zeichenProblem(wert);
      return problem ? [`${name} ${problem} (${abhilfe})`] : [];
    }),
  );
  return probleme.flat();
}

async function kundenname({ contactId, buyerName }: Pick<ForeignInvoiceProposal, "contactId" | "buyerName">): Promise<string> {
  if (!contactId) return buyerName ?? "";
  const [kontakt] = await db.select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  return kontakt?.name ?? "";
}

/**
 * Hinweise zum Vorschlag. Bei Storno und Korrektur nur zur bereinigten Nummer: Sie heben eine gebuchte Rechnung auf und
 * müssen sich übernehmen lassen, wie sie sind; ihre Nummer steht danach nur noch auf anderen Blättern, dort mit Ersatzzeichen.
 */
export async function zeichenHinweise(vorschlag: ForeignInvoiceProposal, gelieferteNummer: string, invoice: IncomingInvoice | null): Promise<string[]> {
  const entfernt = [...new Set(gelieferteNummer)].filter((zeichen) => ohneUnsichtbares(zeichen) === "").flatMap(codepunkte);
  const { nummer } = belegartWorte(vorschlag.art);
  const nichtGesetzt = invoice && isCancellation(invoice) ? [] : await nichtDruckbar(vorschlag, await kundenname(vorschlag));
  const ausweg = nichtGesetzt.length === 0 || (await zeichenVerhindern()) ? "" : " Enthält eine deiner eigenen Schriften das Zeichen, kann es bleiben.";
  return [
    ...(entfernt.length > 0 ? [`Aus der ${nummer} hat Haben unsichtbare Zeichen entfernt (${entfernt.join(", ")}).`] : []),
    ...nichtGesetzt.map((problem) => `${problem}.${ausweg}`),
  ];
}
