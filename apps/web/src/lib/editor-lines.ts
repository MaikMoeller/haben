// Positionen im Editor von Rechnung und Angebot: Eingabestand je Zeile und seine Prüfung (InvoiceEditor.tsx)
import {
  type Arbeitsanteil,
  arbeitsanteilProblem,
  DISCOUNT_AMOUNT_MAX,
  type Cents,
  discountInput,
  formatDecimal,
  formatQuantity,
  LINE_DESCRIPTION_MAX,
  lineAmount,
  LINE_QUANTITY_MAX,
  LINE_UNIT_PRICE_MAX,
  lineDiscountProblem,
  negateDiscount,
  parseDiscount,
  parseEuro,
  parseQuantity,
  type Discount,
  type InvoiceLineInput,
  type QuoteLineKind,
} from "@haben/core";
import { wirksam } from "./editor-kaution.ts";
import { mitWertenAus, ohnePflichtwerte, ohneVorgabe, vergleichbar } from "./pflichtfelder.ts";
import type { DraftInput } from "../server/modules/rechnungen/index.ts";

export interface LineState extends PositionsZuordnung {
  key: number;
  description: string;
  /** Mehrzeilige Beschreibung unter der Bezeichnung */
  detail: string;
  /** Artikelnummer (BT-155), aus dem Artikel kopiert und änderbar */
  itemNumber: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  taxRate: 1900 | 700 | 0;
  /** Nur im offenen Editor, solange die Behandlung einen festen Satz vorgibt (#4588). */
  regularTaxRate?: LineState["taxRate"] | undefined;
  /** Positionsrabatt wie eingegeben, „10 %“ oder „50,00“ */
  discount: string;
  /** Beim Einfügen übernommener Betrag je Einheit, bis der Rabatt von Hand geändert wird. */
  discountPerUnit?: Cents | undefined;
  /** Nur im Angebot: optional oder Alternative zur Hauptposition davor */
  kind: QuoteLineKind | null;
  /** Nur im Angebot: laufende Position (#4218) */
  recurring?: boolean;
  /** Arbeits-, Maschinen- und Fahrtkosten (§ 35a EStG, #712), aus dem Artikel vorbelegt */
  arbeitskosten: boolean;
  /** Teil davon wie eingegeben, „60 %“ oder „24,00“ je Einheit (#3620); null = die ganze Position, "" = Feld offen und noch leer */
  arbeitsanteil: string | null;
  /** Überschrift über der Position (#2084); null = keine, "" = Feld offen und noch leer */
  heading: string | null;
  /** Textzeile nach der Position (#1210); null = keine, "" = Feld offen und noch leer */
  textAfter: string | null;
  /** Zwischensumme nach der Position (#2084) */
  subtotalAfter: boolean;
  /** Einzelpreis, Betrag und Rabatt auf dem Blatt leer (#2084) */
  hidePrice: boolean;
  /** Nur im Angebot: SHA-256 vom Bild des Artikels (#3342); null = keins */
  imageSha256: string | null;
  /** Das Bild steht nicht auf dem Blatt */
  hideImage: boolean;
  /** Position der Auftragsbestätigung, die die Zeile berechnet (#2828); der Editor zeigt sie nicht, führt sie aber mit */
  confirmationPosition?: number | null;
  /** Lieferschein, den die Position abrechnet (#3546); der Editor nennt ihn und speichert ihn wieder mit */
  deliveryNoteId?: string | null;
  /** Nur in der Rechnung: Kaution (#1664), siehe wirksam */
  kaution?: boolean;
}

/** Ein fester Positionsrabatt gilt für die ganze Zeile. Der Katalog nennt den Betrag je Einheit. */
export function discountForQuantity(quantity: string, unitPrice: Cents): string {
  const value = lineAmount(parseQuantity(quantity) ?? 0, unitPrice);
  return value > 0 ? discountInput({ kind: "betrag", value }) : "";
}

export function updateEditorLine(line: LineState, patch: Partial<LineState>): LineState {
  const next = { ...line, ...patch };
  if (patch.discount !== undefined) delete next.discountPerUnit;
  else if (patch.quantity !== undefined && line.discountPerUnit !== undefined) next.discount = discountForQuantity(patch.quantity, line.discountPerUnit);
  return next;
}

/** Kostenstellen und eigenes Erlöskonto (#1281) einer Position */
export type PositionsZuordnung = Pick<DraftInput["lines"][number], "kost1Id" | "kost2Id" | "ownAccountId">;

/** Position im Entwurf; im Angebot zusätzlich die Art und das Artikelbild */
export type EditorLine = DraftInput["lines"][number] & {
  kind?: QuoteLineKind | null;
  recurring?: boolean | null;
  imageSha256?: string | null;
  hideImage?: boolean | null;
};

let nextKey = 1;

/** Neuer Schlüssel einer Position im Editor (LineRows), auch für Positionen ohne EditorLine wie im freien Lieferschein */
export const newLineKey = () => nextKey++;

/** Bezeichnungen vergleichen, ohne dass Zeilenumbrüche und doppelte Leerzeichen zählen */
export const sameText = (a: string, b: string) => vergleichbar(a) === vergleichbar(b);

/** Texte eines Artikels für die Sprache des Belegs (#2150): je Feld der englische, wenn es ihn gibt, sonst der deutsche */
export function articleTexts(
  article: { description: string; detail: string; descriptionEn: string; detailEn: string },
  language: "de" | "en",
): { description: string; detail: string } {
  if (language === "de") return { description: article.description, detail: article.detail };
  return { description: article.descriptionEn || article.description, detail: article.detailEn || article.detail };
}

type ArticleTextSource = Parameters<typeof articleTexts>[0] & { number: string; requiredFields: readonly string[] };

/** Trägt die Position noch Nummer und Texte des Artikels? Ihre Werte zu seinen Pflichtfeldern (#1142) zählen dabei nicht */
export function wieArtikel(line: { itemNumber: string; description: string; detail: string }, article: ArticleTextSource, language: "de" | "en"): boolean {
  const texts = articleTexts(article, language);
  const ohneWerte = (detail: string) => ohnePflichtwerte(detail, article.requiredFields);
  return article.number === line.itemNumber && sameText(texts.description, line.description) && sameText(ohneWerte(texts.detail), ohneWerte(line.detail));
}

/**
 * Sprache des Belegs wechseln (#2150): Eine Position, die noch genau die Nummer und den Text eines Artikels in der alten
 * Sprache trägt, bekommt seinen Text in der neuen. Von Hand geänderte und freie Positionen bleiben, wie sie sind.
 */
export function linesInLanguage<L extends { itemNumber: string; description: string; detail: string }>(
  lines: readonly L[],
  articles: readonly ArticleTextSource[],
  from: "de" | "en",
  to: "de" | "en",
): L[] {
  if (from === to) return [...lines];
  return lines.map((line) => {
    const article = articles.find((a) => wieArtikel(line, a, from));
    if (!article) return line;
    const { description, detail } = articleTexts(article, to);
    const eigene = ohneVorgabe(line.detail, article.requiredFields, articleTexts(article, from).detail);
    return { ...line, description, detail: mitWertenAus(eigene, detail, article.requiredFields) };
  });
}

/**
 * Einzelpreis einer gespeicherten Position im Feld. Leer bleibt er nur in der leeren Zeile, mit der ein neuer Entwurf
 * beginnt; eine Position mit Beschreibung zeigt auch 0,00 (#2430). Sonst gälte sie nach dem Öffnen als unvollständig: In
 * Rechnung und Angebot fiele sie beim Speichern weg (keepLayout), die wiederkehrende Rechnung ließe sich nicht speichern
 */
export const preisEingabe = (line: { description: string; unitPrice: number }) =>
  line.unitPrice === 0 && line.description.trim() === "" ? "" : formatDecimal(line.unitPrice);

/**
 * Position zu 0,00 € (#2430): Sie lässt sich festschreiben, ein vergessener Preis soll aber auffallen (Hinweis unter der
 * Position). Nur vollständige Positionen, sonst steht schon ein Fehler am Feld; Menge × Preis gerundet wie beim Buchen
 */
export const nullPosition = (line: { valid: boolean; quantity: number; unitPrice: number }) => line.valid && lineAmount(line.quantity, line.unitPrice) === 0;

export function toLineState(line: EditorLine): LineState {
  return {
    ...emptyLine(line.unit, line.kaution ? 1900 : line.taxRate), // gespeichert ist die Kaution mit 0 %
    description: line.description,
    detail: line.detail ?? "",
    itemNumber: line.itemNumber ?? "",
    quantity: formatQuantity(line.quantity),
    unitPrice: preisEingabe(line),
    ...(line.kost1Id === undefined ? {} : { kost1Id: line.kost1Id }),
    ...(line.kost2Id === undefined ? {} : { kost2Id: line.kost2Id }),
    ...(line.ownAccountId === undefined ? {} : { ownAccountId: line.ownAccountId }),
    discount: discountInput(line.discount),
    kind: line.kind ?? null,
    ...(line.recurring ? { recurring: true } : {}),
    arbeitskosten: line.arbeitskosten ?? false,
    arbeitsanteil: line.arbeitsanteil ? discountInput(line.arbeitsanteil) : null,
    heading: line.heading ? line.heading : null,
    textAfter: line.textAfter ? line.textAfter : null,
    subtotalAfter: line.subtotalAfter ?? false,
    hidePrice: line.hidePrice ?? false,
    imageSha256: line.imageSha256 ?? null,
    hideImage: line.hideImage ?? false,
    confirmationPosition: line.confirmationPosition ?? null,
    ...(line.deliveryNoteId ? { deliveryNoteId: line.deliveryNoteId } : {}),
    ...(line.kaution ? { kaution: true } : {}),
  };
}

/** Leere Zeile mit Einheit und Satz der letzten */
export const emptyLine = (unit: string, taxRate: 1900 | 700 | 0): LineState => ({
  key: newLineKey(),
  description: "",
  detail: "",
  itemNumber: "",
  quantity: "1",
  unit,
  unitPrice: "",
  taxRate,
  discount: "",
  kind: null,
  arbeitskosten: false,
  arbeitsanteil: null,
  heading: null,
  textAfter: null,
  subtotalAfter: false,
  hidePrice: false,
  imageSha256: null,
  hideImage: false,
});

export type ParsedLine = InvoiceLineInput &
  PositionsZuordnung & {
    detail: string;
    itemNumber: string;
    discount: Discount | null;
    kind: QuoteLineKind | null;
    recurring?: boolean;
    arbeitskosten: boolean;
    arbeitsanteil: Arbeitsanteil | null;
    heading: string;
    textAfter: string;
    subtotalAfter: boolean;
    hidePrice: boolean;
    imageSha256: string | null;
    hideImage: boolean;
    confirmationPosition?: number | null;
    deliveryNoteId?: string;
    kaution?: boolean;
    valid: boolean;
    discountError: boolean;
  };

/** Im Eingabefeld steht ein Betrag ohne Vorzeichen. Beim Rechnen folgt er der Position bzw. der Korrektur. */
export function parseEditorDiscount(text: string, negative: boolean) {
  const discount = parseDiscount(text);
  return negative && discount !== "ungültig" ? negateDiscount(discount) : discount;
}

/** Kennzeichen und Arbeitsanteil einer Position; ohne „Teils Arbeit“ gilt der Text im Feld nicht. fehler: was am Feld zu melden ist */
export function parseArbeitskosten({ arbeitskosten, arbeitsanteil: text, unitPrice }: Pick<LineState, "arbeitskosten" | "arbeitsanteil" | "unitPrice">) {
  if (!arbeitskosten || text === null) return { arbeitskosten, arbeitsanteil: null, fehler: null };
  // Liest sich wie ein Rabatt: „60 %“ oder „24,00“
  const anteil = parseDiscount(text);
  if (anteil === null) return { arbeitskosten, arbeitsanteil: null, fehler: "Arbeitsanteil fehlt." };
  if (anteil === "ungültig") return { arbeitskosten, arbeitsanteil: null, fehler: "Arbeitsanteil muss ein Prozentsatz bis 100 % oder ein Betrag sein." };
  const preis = parseEuro(unitPrice);
  // Ohne lesbaren Einzelpreis meldet nur dessen Feld etwas
  const problem = preis === null ? null : arbeitsanteilProblem({ unitPrice: preis, arbeitskosten, arbeitsanteil: anteil });
  return { arbeitskosten, arbeitsanteil: anteil, fehler: problem && `${problem}.` };
}

export function parseLine(eingabe: LineState): ParsedLine {
  const line = wirksam(eingabe);
  const quantity = parseQuantity(line.quantity);
  const unitPrice = parseEuro(line.unitPrice);
  const discount = parseEditorDiscount(line.discount, (unitPrice ?? 0) < 0);
  const { fehler: anteilFehler, ...kosten } = parseArbeitskosten(line);
  const parsed = {
    description: line.description.trim(),
    detail: line.detail.trim(),
    itemNumber: line.itemNumber.trim(),
    quantity: quantity ?? 0,
    unit: line.unit,
    unitPrice: unitPrice ?? 0,
    taxRate: line.taxRate,
    ...(line.kost1Id === undefined ? {} : { kost1Id: line.kost1Id }),
    ...(line.kost2Id === undefined ? {} : { kost2Id: line.kost2Id }),
    ...(line.ownAccountId === undefined ? {} : { ownAccountId: line.ownAccountId }),
    discount: discount === "ungültig" ? null : discount,
    kind: line.kind,
    ...(line.recurring ? { recurring: true } : {}),
    ...kosten,
    heading: line.heading?.trim() ?? "",
    textAfter: line.textAfter?.trim() ?? "",
    subtotalAfter: line.subtotalAfter,
    hidePrice: line.hidePrice,
    imageSha256: line.imageSha256,
    hideImage: line.hideImage,
    confirmationPosition: line.confirmationPosition ?? null,
    ...(line.deliveryNoteId ? { deliveryNoteId: line.deliveryNoteId } : {}),
    ...(line.kaution ? { kaution: true } : {}),
  } satisfies Partial<ParsedLine>;
  const discountError = discount === "ungültig" || lineDiscountProblem(parsed) !== null;
  return {
    ...parsed,
    discountError,
    valid: quantity !== null && quantity > 0 && unitPrice !== null && line.description.trim() !== "" && !discountError && anteilFehler === null,
  };
}

/** Felder einer Position mit eigener Prüfung, in der Reihenfolge der Tabelle */
export const POSITIONS_FELDER = ["bezeichnung", "arbeitsanteil", "menge", "einzelpreis", "rabatt"] as const;
export type PositionsFeld = (typeof POSITIONS_FELDER)[number];

/** Schlüssel eines Felds der Position für useSubmitCheck */
export const positionsSchluessel = (key: number, feld: PositionsFeld) => `pos-${key}-${feld}`;

/** Was die Fehler einer Position braucht; ohne Rabatt (Serienrechnung) und ohne Arbeitsanteil bleibt deren Fehler null */
type PositionsEingabe = Pick<LineState, "description" | "quantity" | "unitPrice"> & { discount?: string } & Partial<
    Pick<LineState, "arbeitskosten" | "arbeitsanteil" | "kaution">
  >;

// Meldungen nennen das Feld mit dem Namen über ihm und sagen knapp, was fehlt oder nicht stimmt; ohne Anrede und ohne
// Beispiel, die Felder zeigen die Form schon (#355)
const RABATT_UNLESBAR = "Rabatt muss ein Prozentsatz bis 100 % oder ein Betrag sein.";

export function bezeichnungFehler(text: string): string | null {
  const bezeichnung = text.trim();
  if (bezeichnung === "") return "Bezeichnung fehlt.";
  return bezeichnung.length > LINE_DESCRIPTION_MAX ? `Bezeichnung darf höchstens ${LINE_DESCRIPTION_MAX} Zeichen lang sein.` : null;
}

export function mengeFehler(text: string): string | null {
  if (text.trim() === "") return "Menge fehlt.";
  const menge = parseQuantity(text);
  if (menge === null || menge <= 0) return "Menge muss eine Zahl über 0 sein.";
  return menge > LINE_QUANTITY_MAX ? `Menge darf höchstens ${formatQuantity(LINE_QUANTITY_MAX)} sein.` : null;
}

export function einzelpreisFehler(text: string): string | null {
  if (text.trim() === "") return "Einzelpreis fehlt.";
  const preis = parseEuro(text);
  if (preis === null) return "Einzelpreis ist kein gültiger Betrag.";
  return Math.abs(preis) > LINE_UNIT_PRICE_MAX
    ? `Einzelpreis muss zwischen ${formatDecimal(-LINE_UNIT_PRICE_MAX)} und ${formatDecimal(LINE_UNIT_PRICE_MAX)} liegen.`
    : null;
}

function rabattFehler(line: PositionsEingabe & { discount: string }): string | null {
  const unitPrice = parseEuro(line.unitPrice) ?? 0;
  const discount = parseEditorDiscount(line.discount, unitPrice < 0);
  if (discount === "ungültig") return RABATT_UNLESBAR;
  const problem = lineDiscountProblem({ quantity: parseQuantity(line.quantity) ?? 0, unitPrice, discount });
  if (problem) return `${problem}.`;
  return discount?.kind === "betrag" && Math.abs(discount.value) > DISCOUNT_AMOUNT_MAX
    ? `Rabatt darf als Betrag höchstens ${formatDecimal(DISCOUNT_AMOUNT_MAX)} sein.`
    : null;
}

/**
 * Je Feld der Position der Fehler, der nur dieses Feld nennt, mit den Grenzen des Servers (invoiceLineInputSchema,
 * discountSchema); null, wo die Angabe stimmt. Die Meldungen stehen untereinander unter der Zeile (DESIGN.md, Gesperrte Knöpfe).
 */
export function positionsFehler(eingabe: PositionsEingabe): Record<PositionsFeld, string | null> {
  const line = wirksam(eingabe);
  return {
    bezeichnung: bezeichnungFehler(line.description),
    arbeitsanteil: parseArbeitskosten({ arbeitskosten: false, arbeitsanteil: null, ...line }).fehler,
    menge: mengeFehler(line.quantity),
    einzelpreis: einzelpreisFehler(line.unitPrice),
    rabatt: line.discount === undefined ? null : rabattFehler({ ...line, discount: line.discount }),
  };
}

/** Fehler aller Positionen, je Position und Feld ein Schlüssel (positionsSchluessel) */
export function positionenFehler(lines: readonly (PositionsEingabe & { key: number })[]): Record<string, string | null> {
  return Object.fromEntries(
    lines.flatMap((line) => {
      const fehler = positionsFehler(line);
      return POSITIONS_FELDER.map((feld) => [positionsSchluessel(line.key, feld), fehler[feld]]);
    }),
  );
}
