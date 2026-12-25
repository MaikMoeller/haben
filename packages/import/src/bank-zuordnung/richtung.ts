import { normalizeColumnName } from "../csv-import/mapping.ts";

/**
 * Angaben, an denen Haben die Richtung eines Umsatzes erkennt (#521): DBIT und CRDT (ISO 20022, `CreditDebitCode`, wie in
 * der Beispieldatei im Issue), D und C (SWIFT MT940, Feld 61), S und H (DATEV, „Soll/Haben-Kennzeichen“), Soll und Haben
 * (PayPal, „Auswirkung auf Guthaben“), Ausgang und Eingang (DKB, „Umsatztyp“). Debit und Credit sowie DR und CR stehen in
 * englischsprachigen Kontoauszügen; dafür liegt keine Beispieldatei vor. Alles andere ist ein Fehler in der Zeile, nie
 * still ein Eingang; auch RD und RC, die Stornos in MT940.
 */
const AUSGANG = ["dbit", "d", "debit", "dr", "s", "soll", "ausgang"];
const EINGANG = ["crdt", "c", "credit", "cr", "h", "haben", "eingang"];

export function directionOf(value: string): "ausgang" | "eingang" | null {
  const text = value.trim().toLowerCase();
  if (AUSGANG.includes(text)) return "ausgang";
  return EINGANG.includes(text) ? "eingang" : null;
}

/** Spalten, deren Name nur die Richtung meinen kann. „Soll/Haben“ kann auch ein Betrag sein, „Richtung“ etwas anderes. */
const EINDEUTIG = ["CdtDbtInd", "Soll/Haben-Kennzeichen", "S/H", "Debit/Credit"].map(normalizeColumnName);

/**
 * Soll Haben die Spalte als Richtung vorschlagen? `rows` sind je Zeile Betrag (null, wenn unlesbar), ob er ein Plus
 * trägt, und die Angabe. Ein eindeutiger Name genügt, sonst braucht es eine bekannte Angabe. Tragen Beträge selbst ein
 * Vorzeichen und widerspricht ihm keine Angabe, zählt es wie bisher und die Richtung bliebe nur im Weg. Ein Betrag von
 * 0,00 € sagt dazu nichts.
 */
export function suggestsDirection(name: string, rows: readonly { cents: number | null; plus: boolean; value: string }[]): boolean {
  const known = rows.flatMap(({ cents, value }) => {
    const richtung = directionOf(value);
    return richtung && cents ? [{ minus: cents < 0, ausgang: richtung === "ausgang" }] : [];
  });
  const signed = rows.some(({ cents, plus }) => cents && (cents < 0 || plus));
  if (signed && known.every(({ minus, ausgang }) => minus === ausgang)) return false;
  return EINDEUTIG.includes(normalizeColumnName(name)) || rows.some(({ value }) => directionOf(value));
}
