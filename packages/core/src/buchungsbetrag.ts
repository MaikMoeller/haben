import type { JournalZeile } from "./journal-kennzahlen.ts";
import type { Kontenrahmen } from "./kontenplan.ts";
import { ACCOUNTS } from "./posting.ts";
import { mitSelbstGeschuldeterSteuer, selbstGeschuldeteSteuerzeilen } from "./selbst-geschuldete-steuer.ts";

type Zeile = Pick<JournalZeile, "account" | "debit" | "credit" | "taxCode">;

const summe = (zeilen: readonly Zeile[], seite: "debit" | "credit") => zeilen.reduce((s, z) => s + z[seite], 0);

/** Umsatzsteuer, die bei Ist mit der Zahlung von „nicht fällig“ auf fällig geht (oder zurück), je Satz für sich */
function faelligGeworden(kontenrahmen: Kontenrahmen, zeilen: readonly Zeile[]): number {
  const { ust, ustNichtFaellig } = ACCOUNTS[kontenrahmen];
  const auf = (konto: string, seite: "debit" | "credit") =>
    summe(
      zeilen.filter((z) => z.account === konto),
      seite,
    );
  return ([1900, 700] as const).reduce((s, satz) => {
    const [offen, faellig] = [ustNichtFaellig[satz], ust[satz]];
    return s + Math.min(auf(offen, "debit"), auf(faellig, "credit")) + Math.min(auf(offen, "credit"), auf(faellig, "debit"));
  }, 0);
}

/**
 * Betrag einer Buchung für die Anzeige: die Sollseite ohne Steuer, für die in dieser Buchung kein Geld fließt.
 * Selbst geschuldete Steuer (§ 13b, innergemeinschaftlicher Erwerb) bekommt der Lieferant nicht, es bleibt der gezahlte
 * Betrag. Bei Ist bucht eine Zahlung neben Bank an Forderungen „Umsatzsteuer nicht fällig“ an „Umsatzsteuer“. Besteht die
 * Buchung nur aus solcher Steuer, und in jeder anderen, auch Eröffnung und Abschluss, gilt die Sollseite.
 */
export function buchungsbetrag(kontenrahmen: Kontenrahmen, zeilen: readonly Zeile[]): number {
  const selbstGeschuldet = selbstGeschuldeteSteuerzeilen(kontenrahmen, zeilen);
  const rest = mitSelbstGeschuldeterSteuer(zeilen) ? zeilen.filter((_, i) => !selbstGeschuldet[i]) : zeilen;
  const gezahlt = Math.min(summe(rest, "debit"), summe(rest, "credit"));
  return gezahlt - faelligGeworden(kontenrahmen, rest) || summe(zeilen, "debit");
}
