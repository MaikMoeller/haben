import { FORM43, form43KostenartZeile, form43Summen, type Form43Werte } from "./bwa.ts";
import { FORM01, form01KostenartZeile, form01Summen, type Form01Werte } from "./bwa-form01.ts";
import type { BwaForm } from "./bwa-kennzahlen.ts";
import type { Kostenart } from "./bwa-kostenart.ts";
import type { Zeitraum } from "./bwa-zeitraum.ts";
import { roundHalfAwayFromZero, type BasisPoints, type Cents } from "./money.ts";
import { distribute } from "./rabatt.ts";

/*
 * Plan für die BWA (#1611): ein Betrag je Kostenart und Monat des Wirtschaftsjahres. Die Kostenart ist Form 43 und Form 01
 * gemeinsam und hängt nicht am Kontenrahmen (bwa-kostenart.ts); die Zeilen der Form entstehen erst beim Anzeigen. So gilt ein
 * Plan nach einem Wechsel der Rechtsform, der Gewinnermittlung oder des Kontenrahmens weiter. Ein Plan bucht nichts.
 */

/**
 * Was sich planen lässt: alle Kostenarten außer den Bestandsveränderungen, die erst die Inventur am Jahresende ergibt. Die
 * verrechneten kalkulatorischen Kosten gehören dazu: Ihr Gegenstück steht bei den sonstigen Kosten und zählte sonst allein.
 */
export const PLAN_KOSTENARTEN = [
  "erloese",
  "sonstigeErloese",
  "eigenleistungen",
  "material",
  "fremdleistungen",
  "personal",
  "raum",
  "betrieblicheSteuern",
  "versicherungen",
  "kfz",
  "werbeReise",
  "warenabgabe",
  "abschreibungen",
  "instandhaltung",
  "sonstigeKosten",
  "zinsaufwand",
  "zinsertrag",
  "neutralAufwand",
  "neutralErtrag",
  "kalkulatorisch",
  "ertragsteuern",
] as const satisfies readonly Exclude<Kostenart, "bestandsveraenderungen">[];

export type PlanKostenart = (typeof PLAN_KOSTENARTEN)[number];

/** Ein Planbetrag, ohne Umsatz- und Vorsteuer; Erträge und Kosten sind positiv wie in den Zeilen der BWA */
export interface PlanWert {
  kostenart: PlanKostenart;
  /** Der Erste des Monats als ISO-Datum, damit der Wert auch bei abweichendem Wirtschaftsjahr eindeutig ist */
  monat: string;
  betrag: Cents;
}

/** „2026-03“ aus einem ISO-Datum */
const monatVon = (datum: string) => datum.slice(0, 7);

/** Die Monate eines Zeitraums, je der Erste; ein angefangener Monat (Rumpfjahr ab der Gründung) zählt ganz */
export function planMonate({ von, bis }: Zeitraum): string[] {
  const index = (datum: string) => Number(datum.slice(0, 4)) * 12 + Number(datum.slice(5, 7)) - 1;
  const start = index(von);
  return Array.from({ length: index(bis) - start + 1 }, (_, i) => {
    const jahr = Math.floor((start + i) / 12);
    return `${String(jahr).padStart(4, "0")}-${String(((start + i) % 12) + 1).padStart(2, "0")}-01`;
  });
}

/** Der Jahreswert aus Basis und Regler (500 = +5 %), auf volle Euro gerundet: Ein Plan auf den Cent täuscht Genauigkeit vor */
export function planJahreswert(basis: Cents, regler: BasisPoints): Cents {
  return roundHalfAwayFromZero((basis * (10_000 + regler)) / 1_000_000) * 100;
}

/**
 * Verteilt einen Jahreswert auf die Monate, saisonal nach den Beträgen der Basis; zusammen ergeben sie genau den Jahreswert.
 * Gleichmäßig ohne Basis und wenn ein Monat gegen die Jahressumme läuft (etwa eine Erstattung): Sonst bekäme er einen
 * negativen Planbetrag und die übrigen zu viel.
 */
export function verteilePlan(jahreswert: Cents, basisJeMonat: readonly Cents[]): Cents[] {
  const summe = basisJeMonat.reduce((s, b) => s + b, 0);
  const saisonal = summe !== 0 && basisJeMonat.every((b) => b === 0 || Math.sign(b) === Math.sign(summe));
  return distribute(jahreswert, saisonal ? [...basisJeMonat] : basisJeMonat.map(() => 1));
}

/**
 * Zeilen der Form 43, die der Plan nicht kennt: Die Umsatzsteuer folgt aus den Umsätzen, die Überleitung aus der EÜR, und der
 * Buchwert der Abgänge hat keine Kostenart. „ergebnis“ enthält im Ist die Umsatzsteuer; dafür gibt es `ergebnisOhneUst`.
 */
const NICHT_GEPLANT_43 = [
  "umsatzsteuer",
  "ustErstattung",
  "summeEinnahmen",
  "buchwertAnlagenabgang",
  "vorsteuer",
  "ustZahlung",
  "summeAusgaben",
  "ergebnis",
  "nichtAbziehbar",
  "gewinnEuer",
] as const;

const NICHT_GEPLANT: Record<BwaForm, ReadonlySet<string>> = {
  form43: new Set(NICHT_GEPLANT_43),
  form01: new Set(["bestandsveraenderungen", "besondereKosten", "unbesetzt"]),
};

/** Ob die Zeile einer Form einen Planbetrag haben kann; sonst steht im Vergleich „nicht geplant“ */
export const istPlanbar = (form: BwaForm, zeile: string): boolean => !NICHT_GEPLANT[form].has(zeile);

/** Zeile der Form, in der ein Planbetrag einer Kostenart steht, und sein Betrag dort */
export function inPlanZeile(form: BwaForm, kostenart: PlanKostenart, betrag: Cents): { zeile: string; betrag: Cents } {
  if (form === "form01") return { zeile: form01KostenartZeile(kostenart), betrag };
  // Form 01 zeigt die verrechneten kalkulatorischen Kosten als Ertrag, Form 43 mindert mit ihnen die verschiedenen Kosten
  return { zeile: form43KostenartZeile(kostenart), betrag: kostenart === "kalkulatorisch" ? 0 - betrag : betrag };
}

/** Summe der Planwerte im Zeitraum je Zeile; `leer` hat für jede Zeile der Form 0 */
function jeZeile<W extends Record<string, Cents>>(leer: W, werte: readonly PlanWert[], { von, bis }: Zeitraum, form: BwaForm): W {
  const summen = new Map<string, Cents>();
  for (const w of werte) {
    if (monatVon(w.monat) < monatVon(von) || monatVon(w.monat) > monatVon(bis)) continue;
    const { zeile, betrag } = inPlanZeile(form, w.kostenart, w.betrag);
    summen.set(zeile, (summen.get(zeile) ?? 0) + betrag);
  }
  return { ...leer, ...Object.fromEntries(summen) };
}

/**
 * Der Plan in den Zeilen der Form 43. Das Ergebnis ist das ohne Umsatz- und Vorsteuer, die nicht geplant sind (`istPlanbar`);
 * mit dem Ist vergleichbar ist es nur mit `ergebnisOhneUst`.
 */
export function planForm43(werte: readonly PlanWert[], zeitraum: Zeitraum): Form43Werte {
  const leer = Object.fromEntries(FORM43.map((d) => [d.key, 0])) as Form43Werte;
  return form43Summen(jeZeile(leer, werte, zeitraum, "form43"));
}

/** Der Plan in den Zeilen der Form 01 */
export function planForm01(werte: readonly PlanWert[], zeitraum: Zeitraum): Form01Werte {
  const leer = Object.fromEntries(FORM01.map((d) => [d.key, 0])) as Form01Werte;
  return form01Summen(jeZeile(leer, werte, zeitraum, "form01"));
}
