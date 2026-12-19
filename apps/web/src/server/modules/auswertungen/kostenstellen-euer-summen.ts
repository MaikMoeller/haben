import { istEuerEinnahme, type Cents, type EuerAusJournal, type EuerLineKey, type EuerResult } from "@haben/core";

export interface EuerSummenzeile {
  key: EuerLineKey;
  art: "einnahme" | "ausgabe";
  betrag: Cents;
}

export const euerZeilenart = (key: EuerLineKey): EuerSummenzeile["art"] => (key === "erstatteteUst" || istEuerEinnahme(key) ? "einnahme" : "ausgabe");

function klassifizierteZeilen(summen: Iterable<readonly [EuerLineKey, Cents]>): EuerSummenzeile[] {
  const zeilen: EuerSummenzeile[] = [];
  for (const [key, betrag] of summen) {
    if (betrag === 0) continue;
    // Bei Steuerzahlungen wird die Richtung erst beim Buchen klassifiziert. Die fertige Erstattungszeile ist eine Einnahme.
    zeilen.push({ key, art: euerZeilenart(key), betrag });
  }
  return zeilen;
}

/** Amtliche EÜR-Zeilen eines Beitrags. Aufhebungen behalten ihre Art und mindern sie mit negativem Betrag. */
export function euerBeitragszeilen(beitrag: Pick<EuerAusJournal, "zeilen">): EuerSummenzeile[] {
  return klassifizierteZeilen(Object.entries(beitrag.zeilen) as [EuerLineKey, Cents][]);
}

export function euerZeilenSummen(zeilen: Iterable<EuerSummenzeile>): { einnahmen: Cents; ausgaben: Cents; saldo: Cents } {
  const summen = { einnahme: 0, ausgabe: 0 };
  for (const { art, betrag } of zeilen) summen[art] += betrag;
  return { einnahmen: summen.einnahme, ausgaben: summen.ausgabe, saldo: summen.einnahme - summen.ausgabe };
}

/** Jahreswerte ohne Zahlungsdatum, etwa AfA aus dem Anlagenverzeichnis. Der Aufrufer ergänzt diese Differenz nur im ganzen EÜR-Jahr. */
export function euerAbschlussDifferenzen(
  jahresbeitragszeilen: Iterable<EuerSummenzeile>,
  ergebnis: Pick<EuerResult, "einnahmen" | "ausgaben">,
): EuerSummenzeile[] {
  const differenzen = new Map<EuerLineKey, Cents>();
  for (const { key, betrag } of jahresbeitragszeilen) differenzen.set(key, (differenzen.get(key) ?? 0) - betrag);
  for (const { key, amount } of [...ergebnis.einnahmen, ...ergebnis.ausgaben]) differenzen.set(key, (differenzen.get(key) ?? 0) + amount);
  return klassifizierteZeilen(differenzen);
}
