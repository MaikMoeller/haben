import { type BankCsvField, type BankCsvFile, type BankCsvMapping, findSavedHeader, initialMapping } from "@haben/import/bank-zuordnung";

export type ZuordnungStart = {
  headerRow: number;
  mapping: BankCsvMapping;
  saved: boolean;
  /** „Vorzeichen umkehren“ war gesetzt und ist mit einer neuen Spalte entfallen; der Dialog sagt es */
  umkehrenEntfallen?: boolean;
};

/** Zählt am Betrag sein Vorzeichen? Sonst sagen Richtung oder Soll und Haben, was ein Ausgang ist (#521). */
export function vorzeichenZaehlt({ columns }: BankCsvMapping): boolean {
  return (["direction", "debit", "credit"] as const).every((key) => (columns[key] ?? null) === null);
}

/** Legt eine Spalte auf ein Feld; „Vorzeichen umkehren“ fällt weg, sobald das Vorzeichen nicht mehr zählt. */
export function mitSpalte(mapping: BankCsvMapping, key: BankCsvField, index: number | null): BankCsvMapping {
  const next = { ...mapping, columns: { ...mapping.columns, [key]: index } };
  return next.invertSign && !vorzeichenZaehlt(next) ? { ...next, invertSign: false } : next;
}

/** Wahl einer Spalte im Dialog */
export function spalteWaehlen(start: ZuordnungStart, key: BankCsvField, index: number | null): ZuordnungStart {
  const mapping = mitSpalte(start.mapping, key, index);
  const entfallen = Boolean(start.umkehrenEntfallen || start.mapping.invertSign) && !vorzeichenZaehlt(mapping);
  return { ...start, mapping, saved: false, umkehrenEntfallen: entfallen };
}

/** „2 Ausgänge, 1 Eingang“: Umgekehrte Vorzeichen fallen so auch ohne Blick auf jeden Betrag auf */
export function richtungenText(amounts: readonly number[]): string {
  const ausgaenge = amounts.filter((amount) => amount < 0).length;
  const eingaenge = amounts.length - ausgaenge;
  return `${ausgaenge} ${ausgaenge === 1 ? "Ausgang" : "Ausgänge"}, ${eingaenge} ${eingaenge === 1 ? "Eingang" : "Eingänge"}`;
}

/** Übernimmt das anfangs gewählte Konto, sobald die Kontenliste eintrifft, solange der Nutzer nicht selbst wählte. */
export function kontoNachladen(konto: string, vorgabe: string, konten: readonly { id: string }[], manuellGeaendert: boolean): string {
  if (manuellGeaendert || !vorgabe || !konten.some((k) => k.id === vorgabe)) return konto;
  return vorgabe;
}

/**
 * Start-Zuordnung für den Dialog `BankCsvZuordnung`: Übernimmt ein nachträglich geladenes `csvMapping` am Konto
 * (etwa nach `router.invalidate()` direkt nach dem ersten Import), solange der Nutzer im Dialog noch nichts von Hand
 * geändert hat.
 */
export function zuordnungNachladen(
  bisher: ZuordnungStart | null,
  records: BankCsvFile["records"],
  stored: BankCsvMapping | null,
  bearbeitet: boolean,
): ZuordnungStart {
  if (bearbeitet && bisher) return bisher;
  if (bisher && (!stored || findSavedHeader(records, stored.header) < 0)) return bisher;
  return initialMapping(records, stored);
}
