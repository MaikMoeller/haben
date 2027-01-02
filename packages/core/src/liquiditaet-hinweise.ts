import type { Cents } from "./money.ts";
import { datumDeutsch } from "./period.ts";

/*
 * Hinweise zum Startwert der Liquiditätsvorschau (#1381), die Seite (LiquiditaetHinweise) und der Export (#2539) gemeinsam
 * nennen: eigene Datei, weil liquiditaet.ts mit den Rechnungen schon an der Dateigrenze steht.
 */

/** Ein Konto, soweit die Hinweise zum Startwert es lesen; die Kontostände des Servers erfüllen das strukturell */
export interface HinweiseKonto {
  name: string;
  zweck: string;
  /** null: kein Saldo bekannt */
  stand: Cents | null;
  /** Älter als drei Tage */
  alt: boolean;
  /** Tag des Stands; null ohne Import */
  datum: string | null;
  /** Der neueste Import nennt keinen Kontostand (#4343): Tag des letzten Stands der Bank und was seitdem kam; sonst null */
  bankstand: { vom: string; danach: "nichts" | "eingerechnet" | "luecke" } | null;
  /** Dienstleister ohne Anfangsbestand: der Stand ist nur die Summe der Umsätze seit diesem Tag */
  seit: string | null;
  /** Umsätze, die noch keiner Rechnung oder keinem Beleg zugeordnet sind */
  offeneUmsaetze: number;
}

/** Der neueste Import nennt keinen Kontostand (#4343): von wann der Stand der Bank ist und bis wann Haben weitergerechnet hat */
function bankstandHinweis({ name, zweck, bankstand, datum }: HinweiseKonto): string[] {
  if (!bankstand) return [];
  const vom = `Der Kontostand von ${name} ist der Stand der Bank vom ${datumDeutsch(bankstand.vom)}`;
  if (bankstand.danach === "luecke")
    return [`${vom}. Weil danach ein Auszug fehlt, fehlen ${zweck === "ruecklage" ? "in der Rücklage" : "im Startwert"} alle Umsätze seitdem.`];
  return [bankstand.danach === "eingerechnet" && datum ? `${vom} plus die Umsätze bis ${datumDeutsch(datum)}.` : `${vom}.`];
}

/**
 * Was den Startwert der Vorschau unsicher macht (fehlende oder alte Kontostände, Dienstleister ohne Anfangsbestand, noch
 * nicht zugeordnete Umsätze) und was in ihr fehlt (`weitere`, etwa ein Darlehen ohne zugeordnete Rate). Die Texte stehen
 * hier einmal, für den Hinweiskasten der Seite (LiquiditaetHinweise) und den Export (#2539).
 */
export function hinweisTexte(konten: readonly HinweiseKonto[], weitere: readonly string[]): string[] {
  const offen = konten.reduce((s, k) => s + k.offeneUmsaetze, 0);
  return [
    // Eine Rücklage zählt nie zum Startwert, ohne Stand fehlt sie in der Kennzahl Rücklage
    ...konten
      .filter((k) => k.stand === null)
      .map((k) => `Für ${k.name} kennt Haben keinen Kontostand; er fehlt ${k.zweck === "ruecklage" ? "in der Rücklage" : "im Startwert"}.`),
    // Den Tag nennt bei einem Rückfall auf den letzten Stand der Bank schon dessen Satz
    ...konten.flatMap((k) => (k.alt && k.datum && !k.bankstand ? [`Der Kontostand von ${k.name} ist vom ${datumDeutsch(k.datum)}.`] : [])),
    ...konten.flatMap(bankstandHinweis),
    // Ohne Anfangsbestand fehlt, was vor dem ersten Umsatz schon beim Dienstleister lag (#2503)
    ...konten.flatMap((k) =>
      k.seit
        ? [`Für ${k.name} zählt nur die Summe der Umsätze seit ${datumDeutsch(k.seit)}; den Anfangsbestand trägst du unter Bank bei „Name und Zweck“ ein.`]
        : [],
    ),
    ...(offen > 0
      ? [`${offen} ${offen === 1 ? "Umsatz ist" : "Umsätze sind"} noch nicht zugeordnet; die Rechnung oder der Beleg dazu kann hier noch als offen zählen.`]
      : []),
    ...weitere,
  ];
}
