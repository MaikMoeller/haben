import { formatEuro } from "@haben/core";

// Der Leitsatz über den Kennzahlen der Auswertungen (#1253). Er formuliert nur: `gewinn` ist `euer.gewinn`,
// dieselbe Zahl wie die Gewinn-Karte (Zufluss und Abfluss, brutto laut EÜR); eine eigene Rechnung gibt es hier nicht.
export function ergebnisSatz(a: {
  jahr: number;
  aktuellesJahr: number;
  gewinn: number;
  totalEinnahmen: number;
  totalAusgaben: number;
  bilanz: boolean;
}): string {
  const laufend = a.jahr >= a.aktuellesJahr;
  if (a.totalEinnahmen === 0 && a.totalAusgaben === 0) {
    return laufend ? `Für ${a.jahr} sind noch keine Einnahmen oder Ausgaben gebucht.` : `Für ${a.jahr} gibt es keine Einnahmen oder Ausgaben.`;
  }
  const betrag = formatEuro(Math.abs(a.gewinn));
  const bisher = laufend ? "bisher " : "";
  if (a.bilanz) {
    const vorn = "In dieser Auswertung (inkl. Abschreibungen)";
    const hinten = "; den Gewinn zeigt der Jahresabschluss.";
    if (a.gewinn === 0) return `${vorn} gleichen sich Einnahmen und Ausgaben für ${a.jahr} ${bisher}aus${hinten}`;
    return `${vorn} ergibt sich für ${a.jahr} ${bisher}ein ${a.gewinn > 0 ? "Überschuss" : "Fehlbetrag"} von ${betrag}${hinten}`;
  }
  const vorn = `${a.jahr} hast du ${bisher}`;
  if (a.gewinn === 0) return `${vorn}weder Gewinn noch Verlust gemacht (EÜR, nach Zahlung).`;
  return `${vorn}${betrag} ${a.gewinn > 0 ? "Gewinn" : "Verlust"} gemacht (EÜR, nach Zahlung).`;
}
