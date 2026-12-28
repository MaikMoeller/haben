import { amountError, formatDecimal, formatEuro, hoechstensRaten, MAX_RATEN, parseEuro, type Cents, type Rate } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";

/*
 * Zustand und Prüfung der Seite „Ratenzahlung vereinbaren“ (#4065). Beträge stehen als Text im Formular, damit Zwischenstände
 * wie „400,“ stehen bleiben; ob alles aufgeht, prüft beim Speichern noch einmal ratenProblem auf dem Server.
 */

export interface RatenZeile {
  key: string;
  dueDate: string;
  betrag: string;
}

export interface Teilung {
  art: "anzahl" | "betrag";
  wert: string;
}

export const zeilenAus = (raten: readonly Rate[]): RatenZeile[] =>
  raten.map(({ dueDate, amount }) => ({ key: crypto.randomUUID(), dueDate, betrag: amount > 0 ? formatDecimal(amount) : "" }));

export const ratenAus = (zeilen: readonly RatenZeile[]): Rate[] => zeilen.map(({ dueDate, betrag }) => ({ dueDate, amount: parseEuro(betrag) ?? 0 }));

/** Anzahl, mit der das Formular beginnt: drei Raten, bei einem Rest von zwei Cent zwei */
export const vorgabeAnzahl = (open: Cents) => String(Math.min(3, hoechstensRaten(open)));

function anzahlFehler(wert: string, open: Cents): string | null {
  const hoechstens = hoechstensRaten(open);
  if (/^\d+$/.test(wert.trim()) && Number(wert) >= 2 && Number(wert) <= hoechstens) return null;
  const grund = hoechstens < MAX_RATEN ? ", jede braucht mindestens einen Cent" : "";
  return `Trag ${hoechstens > 2 ? `2 bis ${hoechstens}` : "2"} Raten ein${grund}.`;
}

/** Fehler der Aufteilung als Satz für das Feld, null wenn daraus mindestens zwei und nicht zu viele Raten werden */
export function teilungFehler({ art, wert }: Teilung, open: Cents): string | null {
  if (art === "anzahl") return anzahlFehler(wert, open);
  const betrag = parseEuro(wert);
  if (betrag === null || betrag <= 0) return amountError("den Betrag je Rate", 40_000);
  if (betrag >= open) return `Trag einen Betrag kleiner als ${formatEuro(open)} ein.`;
  return Math.ceil(open / betrag) > MAX_RATEN
    ? `Trag mindestens ${formatEuro(Math.ceil(open / MAX_RATEN))} ein, sonst werden es mehr als ${MAX_RATEN} Raten.`
    : null;
}

/** Anzahl oder Betrag für ratenVorschlag; nur mit einer Aufteilung ohne Fehler aufrufen */
export const teilungWerte = ({ art, wert }: Teilung) => (art === "anzahl" ? { anzahl: Number(wert) } : { betrag: parseEuro(wert)! });

function terminFehler(dueDate: string, vorher: string | undefined, today: string): string | null {
  if (!dueDate) return "Wähle das Datum.";
  if (vorher === undefined) return dueDate < today ? "Wähle einen Tag ab heute." : null;
  return vorher && dueDate <= vorher ? `Wähle einen Tag nach dem ${formatDate(vorher)}.` : null;
}

/** Fehler je Zeile und Feld, Schlüssel „termin-<key>“ und „betrag-<key>“ */
export function zeilenFehler(zeilen: readonly RatenZeile[], today: string): Record<string, string | null> {
  return Object.fromEntries(
    zeilen.flatMap(({ key, dueDate, betrag }, i) => [
      [`termin-${key}`, terminFehler(dueDate, zeilen[i - 1]?.dueDate, today)],
      [`betrag-${key}`, (parseEuro(betrag) ?? 0) > 0 ? null : amountError(`den Betrag der Rate ${i + 1}`, 40_000)],
    ]),
  );
}

/** Alle Fehler des Formulars; auch einer in der Aufteilung hält das Speichern auf, denn die Zeilen stammen dann noch aus der Angabe davor */
export function formularFehler(stand: { teilung: Teilung; ersterTermin: string; zeilen: readonly RatenZeile[]; open: Cents; today: string }) {
  const { teilung, ersterTermin, zeilen, open, today } = stand;
  const jeZeile = zeilenFehler(zeilen, today);
  // Stimmt nur die Summe nicht, steht der Fehler an der letzten Rate: Dort landet beim Aufteilen auch der Rest
  const letzte = letzterBetrag(zeilen);
  return {
    teilung: teilungFehler(teilung, open),
    ersterTermin: ersterTermin ? null : "Wähle das Datum.",
    ...jeZeile,
    ...(zeilen.length > 0 ? { [letzte]: jeZeile[letzte] ?? summeText(zeilen, open) } : {}),
  };
}

/** Schlüssel des Betrags der letzten Rate in `formularFehler` */
export const letzterBetrag = (zeilen: readonly RatenZeile[]) => `betrag-${zeilen.at(-1)?.key}`;

export const summeDer = (zeilen: readonly RatenZeile[]): Cents => ratenAus(zeilen).reduce((s, r) => s + r.amount, 0);

/** Was an der Summe noch nicht stimmt, null wenn sie dem offenen Betrag entspricht */
export function summeText(zeilen: readonly RatenZeile[], open: Cents): string | null {
  const fehlt = open - summeDer(zeilen);
  if (fehlt === 0) return null;
  return fehlt > 0 ? `Es fehlen noch ${formatEuro(fehlt)} bis zum offenen Betrag.` : `Das sind ${formatEuro(-fehlt)} mehr als offen.`;
}
