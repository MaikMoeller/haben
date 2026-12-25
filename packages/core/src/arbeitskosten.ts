import { z } from "zod/mini";
import { inBasisPoints, inCents } from "./einheit-schema.ts";
import { convertPrice, type PriceMode } from "./invoice.ts";
import { roundHalfAwayFromZero, taxOf, type BasisPoints, type Cents } from "./money.ts";
import {
  DISCOUNT_AMOUNT_MAX,
  discountBasis,
  discountColumns,
  discountedLineAmount,
  discountFromColumns,
  splitDocumentDiscount,
  type Discount,
  type DiscountableLine,
} from "./rabatt.ts";

/**
 * Teil einer Position, der auf Arbeit, Maschinen und Fahrt entfällt (#3620), etwa bei einem Preis für Gerät samt Montage:
 * Prozent der Position oder ein Betrag je Einheit im Preismodus des Belegs. Dieselbe Form wie ein Rabatt, aber immer
 * positiv; das Vorzeichen kommt vom Einzelpreis (Storno, Korrektur). Eine prozentuale Aufteilung durch den
 * Rechnungsaussteller lässt das BMF-Schreiben vom 09.11.2016 zu (Rz. 40).
 */
export type Arbeitsanteil = Discount;

export const arbeitsanteilSchema = z.union([
  z.object({ kind: z.literal("prozent"), value: inBasisPoints(z.int().check(z.minimum(1), z.maximum(10_000))) }),
  z.object({ kind: z.literal("betrag"), value: inCents(z.int().check(z.minimum(1), z.maximum(DISCOUNT_AMOUNT_MAX))) }),
]);

/**
 * Position mit Kennzeichen „Arbeits-, Maschinen- und Fahrtkosten“ (§ 35a Abs. 5 Satz 2 EStG; BMF-Schreiben vom
 * 09.11.2016, BStBl I S. 1213, geändert durch BMF-Schreiben vom 01.09.2021, BStBl I S. 1494, Rz. 39: Arbeitskosten
 * einschließlich der in Rechnung gestellten Maschinen- und Fahrtkosten, ohne Material)
 */
export interface ArbeitskostenLine extends DiscountableLine {
  taxRate: BasisPoints;
  arbeitskosten?: boolean | undefined;
  /** Nur dieser Teil der Position; fehlt oder null = die ganze */
  arbeitsanteil?: Arbeitsanteil | null | undefined;
  /** Abzugsposition einer Schlussrechnung: trägt kein Kennzeichen und zählt nicht zur Grundlage */
  deductionOf?: string | null | undefined;
}

/**
 * Anteil der Arbeits-, Maschinen- und Fahrtkosten einer Rechnung, brutto inklusive Umsatzsteuer, wie ihn der Kunde für
 * § 35a EStG ansetzt; null, wenn keine Position gekennzeichnet ist.
 *
 * Je Steuersatz die gekennzeichneten Positionen (oder ihr Arbeitsanteil) nach Positionsrabatt, um ihren Anteil am Gesamtrabatt des Satzes gemindert
 * (splitDocumentDiscount verteilt den Rabatt wie in computeInvoice). Bei Nettopreisen kommt die Steuer des Satzes dazu.
 * Der Kunde muss den Anteil aus der Rechnung ermitteln können (BMF Rz. 40); einen eigenen Ausweis der Umsatzsteuer darauf
 * verlangt das Schreiben nicht.
 */
export function arbeitskostenAnteil(lines: ArbeitskostenLine[], priceMode: PriceMode, discount: Discount | null = null): Cents | null {
  return arbeitskostenAnteilGesamt([{ lines, priceMode, discount }]);
}

/**
 * Derselbe Anteil über mehrere Belege, etwa eine Rechnung mit ihren Korrekturen: Je Satz kommt die Steuer einmal auf die
 * Summe, wie bei der Korrektur selbst (correctionCalculation). Je Beleg gerundet wiche der Anteil vom Rechnungsbetrag ab (#3861)
 */
export function arbeitskostenAnteilGesamt(belege: { lines: ArbeitskostenLine[]; priceMode: PriceMode; discount?: Discount | null }[]): Cents | null {
  if (!belege.some(({ lines }) => lines.some((line) => line.arbeitskosten && !line.deductionOf))) return null;
  const anteile = belege.flatMap(({ lines, priceMode, discount }) =>
    [...arbeitskostenJeSatz(lines, discount)].map(([rate, { anteil }]) => ({ rate, priceMode, anteil })),
  );
  const summe = (modus: PriceMode, rate: BasisPoints) => anteile.filter((a) => a.priceMode === modus && a.rate === rate).reduce((s, a) => s + a.anteil, 0);
  return [...new Set(anteile.map((a) => a.rate))].reduce((total, rate) => {
    const netto = summe("netto", rate);
    return total + netto + taxOf(netto, rate) + summe("brutto", rate);
  }, 0);
}

/**
 * Arbeit in einer gekennzeichneten Position, nach Positionsrabatt: Er mindert den Arbeitsanteil im selben Verhältnis wie die
 * Position. Ohne Einzelpreis gibt es nichts aufzuteilen.
 */
function arbeitDerPosition(line: ArbeitskostenLine): Cents {
  const summe = discountedLineAmount(line);
  if (!line.arbeitsanteil) return summe;
  if (line.arbeitsanteil.kind === "prozent") return roundHalfAwayFromZero((summe * line.arbeitsanteil.value) / 10_000);
  return arbeitskostenTeil(summe, { anteil: line.arbeitsanteil.value, summe: Math.abs(line.unitPrice) });
}

/** Ein Arbeitsanteil braucht das Kennzeichen und als Betrag Platz im Einzelpreis; null = in Ordnung */
export function arbeitsanteilProblem(line: Pick<ArbeitskostenLine, "unitPrice" | "arbeitskosten" | "arbeitsanteil">): string | null {
  if (!line.arbeitsanteil) return null;
  if (!line.arbeitskosten) return "Ein Arbeitsanteil braucht das Kennzeichen für Arbeit, Maschinen und Fahrt";
  return line.arbeitsanteil.kind === "betrag" && line.arbeitsanteil.value > Math.abs(line.unitPrice) ? "Der Arbeitsanteil ist höher als der Einzelpreis" : null;
}

/** Arbeitsanteil eines Artikels in der Preisart des Belegs: Ein Betrag rechnet sich um wie der Einzelpreis, ein Prozentsatz bleibt */
export function convertArbeitsanteil(anteil: Arbeitsanteil | null, taxRate: BasisPoints, from: PriceMode, to: PriceMode): Arbeitsanteil | null {
  return anteil?.kind === "betrag" ? { kind: "betrag", value: convertPrice(anteil.value, taxRate, from, to) } : anteil;
}

/** Für die Spalten arbeitsanteil_prozent und arbeitsanteil_betrag; höchstens eine ist gesetzt (Check in der Datenbank) */
export function arbeitsanteilColumns(anteil: Arbeitsanteil | null | undefined): {
  arbeitsanteilProzent: BasisPoints | null;
  arbeitsanteilBetrag: Cents | null;
} {
  const { discountPercent, discountAmount } = discountColumns(anteil);
  return { arbeitsanteilProzent: discountPercent, arbeitsanteilBetrag: discountAmount };
}

/** Kennzeichen und Arbeitsanteil einer gespeicherten Position oder eines Artikels als Eingabe */
export function arbeitskostenFelder(row: { arbeitskosten: boolean; arbeitsanteilProzent: BasisPoints | null; arbeitsanteilBetrag: Cents | null }) {
  return { arbeitskosten: row.arbeitskosten, arbeitsanteil: discountFromColumns(row.arbeitsanteilProzent, row.arbeitsanteilBetrag) };
}

/** Kennzeichen und Arbeitsanteil für PDF und XML; was nicht gesetzt ist, fehlt */
export function arbeitskostenImBeleg(line: Pick<ArbeitskostenLine, "arbeitskosten" | "arbeitsanteil">): {
  arbeitskosten?: true;
  arbeitsanteil?: Arbeitsanteil;
} {
  return {
    ...(line.arbeitskosten ? { arbeitskosten: true } : {}),
    ...(line.arbeitsanteil ? { arbeitsanteil: line.arbeitsanteil } : {}),
  };
}

/**
 * Je Steuersatz der Anteil der gekennzeichneten Positionen und die Summe aller Positionen, beide nach Positionsrabatt und
 * um ihren Anteil am Gesamtrabatt gemindert, im Preismodus der Positionen (ohne Steuer bei Nettopreisen).
 * Abzugspositionen zählen nicht mit.
 */
export function arbeitskostenJeSatz(lines: ArbeitskostenLine[], discount: Discount | null = null): Map<BasisPoints, { anteil: Cents; summe: Cents }> {
  const basis = discountBasis(lines);
  const reductions = splitDocumentDiscount(lines, discount);
  const result = new Map<BasisPoints, { anteil: Cents; summe: Cents }>();
  for (const [rate, sum] of basis) {
    const reduction = reductions.get(rate) ?? 0;
    const marked = lines.filter((line) => line.taxRate === rate && line.arbeitskosten && !line.deductionOf).reduce((s, line) => s + arbeitDerPosition(line), 0);
    // Wie bisher: ohne Summe des Satzes kein Anteil, ohne Gesamtrabatt die gekennzeichneten Positionen unverändert
    const anteil = marked === 0 || sum === 0 ? 0 : reduction === 0 ? marked : marked - roundHalfAwayFromZero((reduction * marked) / sum);
    result.set(rate, { anteil, summe: sum - reduction });
  }
  return result;
}

/**
 * Teil eines Betrags, der auf Arbeits-, Maschinen- und Fahrtkosten entfällt, im Verhältnis anteil zu summe eines
 * Steuersatzes, kaufmännisch gerundet. Für Abschläge aus dem Zahlungsplan: Das BMF-Schreiben lässt eine prozentuale
 * Aufteilung durch den Rechnungsaussteller zu (Rz. 40), Abschlagszahlungen zählen nur mit eigener Rechnung, die den
 * Anteil nennt (#1667)
 */
export function arbeitskostenTeil(betrag: Cents, { anteil, summe }: { anteil: Cents; summe: Cents }): Cents {
  if (summe === 0 || anteil === 0) return 0;
  if (anteil === summe) return betrag;
  return roundHalfAwayFromZero((betrag * anteil) / summe);
}
