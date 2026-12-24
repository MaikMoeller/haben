import { EXPENSE_CATEGORIES, hatEigenschaft, type ExpenseCategory } from "@haben/core";
import type { LegacyCategoryRow, LegacySource } from "../../db/schema.ts";

/** „über 50 €“, aber nicht „Übernachtung“ */
export const UEBER = "(?<!\\p{L})über(?!\\p{L})";

/** Kategorie aus Lexoffice grob auf die Ausgabenkategorie von Haben abbilden; sie zählt nur für die EÜR-Aufteilung */
const CATEGORY_HINTS: [RegExp, ExpenseCategory][] = [
  [/bewirtung/i, "bewirtung"],
  // Nur abziehbare Geschenke; „Geschenke über 50 €“ bzw. „nicht abzugsfähig“ sind nicht abziehbar (#2474)
  [new RegExp(`^(?!.*(${UEBER}|nicht abz)).*geschenk`, "iu"), "geschenke"],
  [/geschenk/i, "geschenkeNichtAbziehbar"],
  [/software|lizenz/i, "software"],
  [/hosting|server|cloud|edv|it-/i, "edv"],
  [/hardware|gwg|geringwertig/i, "hardware"],
  [/telefon|mobilfunk/i, "telefon"],
  [/internet/i, "internet"],
  [/büro|buero/i, "buero"],
  [/literatur|zeitschrift|bücher/i, "literatur"],
  [/fortbildung|seminar|weiterbildung/i, "fortbildung"],
  [/übernachtung|hotel/i, "uebernachtung"],
  [/reise|fahrt|bahn|taxi/i, "fahrtkosten"],
  [/porto|versand/i, "porto"],
  [/werbung|marketing/i, "werbung"],
  [/buchführung|buchhaltung|steuerberat/i, "buchfuehrung"],
  [/beratung|rechts/i, "beratung"],
  [/wareneingang|wareneinkauf|handelsware|\bwaren\b/i, "wareneinkauf"],
  [/fremdleistung|subunternehm/i, "fremdleistung"],
  [/kontoführung|gebühr|nebenkosten des geldverkehrs/i, "geldverkehr"],
  [/versicherung/i, "versicherung"],
  [/beitr/i, "beitraege"],
];

const hintedCategory = (text: string): ExpenseCategory => CATEGORY_HINTS.find(([pattern]) => pattern.test(text))?.[1] ?? "sonstiges";

/** Accountable (categoryRow) und JSON-Pakete können in `categoryId` den Schlüssel einer Ausgabenkategorie von Haben nennen */
const OWN_KEYS: readonly LegacySource[] = ["accountable", "import"];

/**
 * Ausgabenkategorie einer Position aus der genauesten Angabe: der Schlüssel von Haben, sonst der Name. Die Export-ZIP von
 * Papierkram hat ihren Text nur in `categoryId` (papierkram-kategorie.ts); Kennungen anderer Quellen treffen kein Muster.
 */
export function categoryFor({ categoryId, name }: Pick<LegacyCategoryRow, "categoryId" | "name">, source: LegacySource): ExpenseCategory {
  if (OWN_KEYS.includes(source) && Object.hasOwn(EXPENSE_CATEGORIES, categoryId) && hatEigenschaft(categoryId, "aufwand")) return categoryId as ExpenseCategory;
  return hintedCategory(name || categoryId);
}

/**
 * Ob die Quelle zu einem Betrag mehrere verschiedene Kategorien nennt, ohne Betrag je Kategorie: Papierkram mit Komma in einem
 * Text (papierkramCategoryKind), FastBill als Liste, von der das Archiv nur den ersten Text führt. Ein Komma im Namen
 * („Zeitschriften, Bücher“) ändert nichts, solange beide Teile dieselbe Kategorie ergeben.
 */
export function hasUnsplitCategories(voucher: { source: LegacySource; raw: Record<string, unknown>; positions: readonly LegacyCategoryRow[] }): boolean {
  const texts =
    voucher.source === "papierkram-export"
      ? voucher.positions.flatMap((p) => (p.name || p.categoryId).split(","))
      : voucher.source === "fastbill" && Array.isArray(voucher.raw.CATEGORY)
        ? voucher.raw.CATEGORY.filter((text) => typeof text === "string")
        : [];
  return new Set(texts.filter((text) => text.trim() !== "").map(hintedCategory)).size > 1;
}
