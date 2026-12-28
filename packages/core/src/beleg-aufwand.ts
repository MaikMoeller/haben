import { ACCOUNTS, EXPENSE_CATEGORIES, type Kontenrahmen } from "./kontenplan.ts";
import type { Cents } from "./money.ts";
import { istSteuerkonto } from "./steuerkonten.ts";

/**
 * Was eine Belegbuchung neben Aufwand und Steuer bucht: Gegenkonto der Zahlung, Entnahme und Einfuhrumsatzsteuer, bei einem
 * offenen Beleg aus der Vorgänger-Buchhaltung den Saldenvortrag (openingDocumentPosting; der Aufwand steht in den alten Büchern)
 */
const keinAufwand = (kontenrahmen: Kontenrahmen): ReadonlySet<string> => {
  const { verbindlichkeiten, kasse, privateinlagen, privatentnahmen, gesellschafter, saldenvortrag } = ACCOUNTS[kontenrahmen];
  return new Set([
    verbindlichkeiten,
    kasse,
    privateinlagen,
    privatentnahmen,
    gesellschafter,
    saldenvortrag,
    EXPENSE_CATEGORIES.einfuhrumsatzsteuer[kontenrahmen],
  ]);
};

/**
 * Aufwand, den ein Beleg gebucht hat, aus den Zeilen seiner Buchung (#1519): das Netto samt der nicht abziehbaren Steuer,
 * ohne Vorsteuerabzug also das Brutto, ohne Privatanteil und in Euro. So viel lässt sich höchstens weiterberechnen. Eine
 * Gutschrift ergibt einen negativen Betrag. Anlagegüter stehen auf ihrem Anlagekonto und zählten hier mit; sie schließt
 * der Aufrufer über die Kategorie aus.
 */
export function gebuchterAufwand(lines: readonly { account: string; debit: Cents; credit: Cents }[], kontenrahmen: Kontenrahmen): Cents {
  const ohne = keinAufwand(kontenrahmen);
  return lines
    .filter((line) => !ohne.has(line.account) && !istSteuerkonto(kontenrahmen, line.account))
    .reduce((sum, line) => sum + line.debit - line.credit, 0);
}
