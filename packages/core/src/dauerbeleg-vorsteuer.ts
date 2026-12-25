import { dauerbelegPositionen, dauerbelegSummen, type DauerbelegBetrag, type DauerbelegPosition } from "./dauerbeleg.ts";
import { PRIVATENTNAHME } from "./kontenplan.ts";
import type { BasisPoints, Cents } from "./money.ts";
import { abziehbareSteuer, VOLLER_ABZUG } from "./vorsteuerabzug.ts";

/*
 * Was ein Dauerbeleg an Vorsteuer bringt und was er den Betrieb kostet, bevor sein Beleg gebucht ist: für die
 * Liquiditätsvorschau (#1381) und „Auswertungen › Verträge“ (#3887).
 */

type Vorlage = { amounts: readonly DauerbelegBetrag[]; taxShown: boolean; kleinbetrag: boolean };

/** Abziehbarer Anteil einer Position; ein Beleg aus dem Lauf hat keinen eigenen, es gelten Firmendaten bzw. Betrieb */
export type AnteilDerPosition = (position: DauerbelegPosition) => BasisPoints;

/**
 * Die Vorsteuer, die die Buchung des Belegs abziehen wird.
 * - Einfuhrumsatzsteuer (Bescheid des Zolls, auch als Position neben Zoll oder Gebühr, #3648): der ganze Betrag der Position
 *   ist Vorsteuer (Kz 62), buchbar nur mit vollem Abzug und ohne Privatanteil (einfuhrumsatzsteuerPosting); einen
 *   Steuerausweis hat sie nicht.
 * - Sonst nur mit ausgewiesener Steuer (§ 15 Abs. 1 Satz 1 Nr. 1 UStG) oder aus einer Kleinbetragsrechnung: die Steuer
 *   der übrigen betrieblichen Positionen (ohne Entnahmen), davon der abziehbare Anteil.
 */
export function erwarteteVorsteuer(vorlage: Vorlage, anteil: AnteilDerPosition): Cents {
  // Die betriebliche Steuer steht in den Positionen der Vorlage, der Privatanteil als Entnahme daneben (#1975)
  const positionen = dauerbelegPositionen(vorlage);
  const entnahme = positionen.some((p) => p.category === PRIVATENTNAHME);
  // Eine Kleinbetragsrechnung gibt die Vorsteuer aus der Aufteilung des Endbetrags (§ 35 Abs. 1 UStDV, #1101)
  const mitSteuer = vorlage.taxShown || vorlage.kleinbetrag;
  const vorsteuer = (p: DauerbelegPosition): Cents => {
    if (p.category === "einfuhrumsatzsteuer") return anteil(p) === VOLLER_ABZUG && !entnahme ? p.net + p.tax : 0;
    if (!mitSteuer || p.category === PRIVATENTNAHME) return 0;
    return abziehbareSteuer(p.tax, anteil(p));
  };
  return positionen.reduce((sum, p) => sum + vorsteuer(p), 0);
}

/**
 * Was ein Termin den Betrieb kostet (#3887): das Brutto der betrieblichen Positionen ohne die abziehbare Vorsteuer. Mit
 * vollem Abzug ist das der Nettobetrag, ohne Abzug (Kleinunternehmer, § 15 Abs. 2 UStG, kein Steuerausweis) der Bruttobetrag.
 * Der Privatanteil ist eine Entnahme und keine Ausgabe; er steht für sich.
 */
export function dauerbelegKosten(vorlage: Vorlage, anteil: AnteilDerPosition): { betrieblich: Cents; privat: Cents } {
  const privat = dauerbelegSummen(vorlage.amounts.filter((a) => a.category === PRIVATENTNAHME)).gross;
  return { betrieblich: dauerbelegSummen(vorlage.amounts).gross - privat - erwarteteVorsteuer(vorlage, anteil), privat };
}
