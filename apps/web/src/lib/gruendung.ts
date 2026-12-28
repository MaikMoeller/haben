import { amountError, bargruendungFehler, bargruendungLines, formatEuro, type Kontenrahmen, KAPITAL_KONTEN, parseEuro } from "@haben/core";
import { boundsError } from "./date-input.ts";
import type { Antworten } from "./einrichtung.ts";
import { formatDate } from "./format.ts";

/*
 * Stammkapital beim Einrichten einer neuen GmbH oder UG (#4172): Eingaben prüfen und die Buchung für die Rückfrage in
 * Zeilen setzen. Regeln und Buchungssatz stehen in @haben/core (gruendung.ts), der Server prüft sie noch einmal.
 */

/** Was in den Feldern steht; ohne Stammkapital ist die Frage übersprungen */
export interface GruendungEingabe {
  stammkapital: string;
  /** Leer = das ganze Stammkapital */
  eingefordert: string;
  tag: string;
}

export type GruendungFehler = Record<keyof GruendungEingabe, string | null>;

/** Die Angaben zum Buchen oder je Feld der Fehler; `gruendung` fehlt, wenn nichts zu buchen ist */
export function gruendungAus(
  { stammkapital, eingefordert, tag }: GruendungEingabe,
  rechtsform: "gmbh" | "ug",
  heute: string,
): { gruendung?: Antworten["gruendung"]; fehler: GruendungFehler } {
  const fehler: GruendungFehler = { stammkapital: null, eingefordert: null, tag: null };
  if (stammkapital.trim() === "") return { fehler };
  const kapital = parseEuro(stammkapital);
  if (kapital === null)
    return { fehler: { ...fehler, stammkapital: amountError("das Stammkapital", rechtsform === "ug" ? 1_000_00 : 25_000_00, { optional: true }) } };
  // Das Feld fehlt bei der UG: Was vor einem Wechsel der Antwort dort stand, gilt nicht
  const teil = rechtsform === "ug" || eingefordert.trim() === "" ? kapital : parseEuro(eingefordert);
  if (teil === null) return { fehler: { ...fehler, eingefordert: amountError("den sofort einzuzahlenden Teil", 12_500_00, { optional: true }) } };
  const angaben = { stammkapital: kapital, eingefordert: teil };
  const tagFehler = tag === "" ? "Wähle den Gründungstag." : boundsError(tag, undefined, heute);
  const alle = { ...fehler, ...bargruendungFehler(rechtsform, angaben), tag: tagFehler };
  return Object.values(alle).some((f) => f !== null) ? { fehler: alle } : { gruendung: { ...angaben, tag }, fehler };
}

/** Die Buchung für die Rückfrage, je Zeile Seite, Konto und Betrag; kurze Namen, damit der Betrag am Handy in eine Zeile passt */
export function gruendungBuchung(kontenrahmen: Kontenrahmen, gruendung: NonNullable<Antworten["gruendung"]>): { label: string; value: string }[] {
  const { gezeichnet, nichtEingefordert } = KAPITAL_KONTEN[kontenrahmen];
  const name = (account: string) => (account === gezeichnet ? "Gezeichnetes Kapital" : account === nichtEingefordert ? "Später einzuzahlen" : "Gesellschafter");
  return [
    { label: "Buchungstag", value: formatDate(gruendung.tag) },
    ...bargruendungLines(kontenrahmen, gruendung).map(({ account, debit, credit }) => ({
      label: `${debit > 0 ? "Soll" : "Haben"} ${account} ${name(account)}`,
      value: formatEuro(debit || credit),
    })),
  ];
}
