import type { Cents } from "./money.ts";

/*
 * Entstandene Einfuhrumsatzsteuer im Altbestand aus Lexware Office (#4615, § 15 Abs. 1 Satz 1 Nr. 2 UStG). Lexware führt sie als
 * eigene Kategorie einer Position zu 0 %: Der Betrag ist selbst die Steuer und steht im Netto. Lexware meldet sie in Kz 62,
 * wie alle Ausgaben nach Belegdatum, auch bei Ist-Versteuerung (https://help.lexware.de/de-form/articles/548036).
 * Namen und Satz der Kategorie nennt die Hilfe nicht, sie stammen aus Belegen, die über die API abgerufen wurden.
 */

/** Auch mit Zusatz: Die Hilfe schreibt „Einfuhrumsatzsteuer (EUSt)“ */
const IMPORT_VAT = /^\s*einfuhrumsatzsteuer\b/i;

/** Ob eine Kategorie aus Lexware Office die Einfuhrumsatzsteuer ist */
export const isLexwareImportVat = (name: string): boolean => IMPORT_VAT.test(name);

/** Einfuhrumsatzsteuer eines Eingangsbelegs, Summe seiner Positionen mit dieser Kategorie */
export function lexwareImportVat(categories: readonly { name: string; net: Cents }[]): Cents {
  return categories.filter((category) => isLexwareImportVat(category.name)).reduce((sum, category) => sum + category.net, 0);
}
