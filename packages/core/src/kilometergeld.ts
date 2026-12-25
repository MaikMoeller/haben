import { lineAmount, type Millis } from "./invoice.ts";
import { type Cents, formatEuro } from "./money.ts";

/**
 * Kilometergeld für Fahrten mit dem Privatfahrzeug hinter einer Schnittstelle, die ein Länderpaket ersetzen kann
 * (#2359): Haben rechnet mit dem deutschen Anbieter, Haben AT liefert in `packages/at` den österreichischen
 * (haben-at#14). Strecke und Betrag rechnet `fahrtKilometergeld` für Formular und Server an einer Stelle.
 */
export interface KilometergeldAnbieter {
  /** Fahrzeugarten für Auswahl und Liste; die Kennung steht in den Details der Pauschale */
  fahrzeuge: readonly { id: string; label: string }[];
  /** Satz in Cent je Kilometer und Kennung des Rechtsstands; null heißt kein Satz, gebucht wird dann nichts */
  satz(datum: string, fahrzeug: string): { satz: Cents; stand: string } | null;
  /** Hinweis über dem Formular für Fahrten */
  hinweis: string;
  /** Kurztext unter der Kachel „Fahrten“ */
  kurz: string;
}

/**
 * Kilometersatz für betriebliche Fahrten mit dem Privatfahrzeug: die Wegstreckenentschädigung nach § 5 BRKG, Auto
 * 0,30 € (Abs. 2), andere motorisierte Fahrzeuge 0,20 € (Abs. 1), über § 9 Abs. 1 Satz 3 Nr. 4a Satz 2 EStG
 */
const KM_SATZ_DE: Record<string, Cents> = { pkw: 30, andere: 20 };

export const kilometergeldDE: KilometergeldAnbieter = {
  fahrzeuge: [
    { id: "pkw", label: "Auto" },
    { id: "andere", label: "Motorrad, Roller oder Moped" },
  ],
  satz: (_datum, fahrzeug) => {
    const satz = Object.hasOwn(KM_SATZ_DE, fahrzeug) ? KM_SATZ_DE[fahrzeug] : undefined;
    return satz === undefined ? null : { satz, stand: "brkg" };
  },
  hinweis:
    `Fahrten zu Kunden, Terminen und auf Geschäftsreisen mit deinem privaten Fahrzeug: ${formatEuro(KM_SATZ_DE.pkw ?? 0)} je gefahrenem Kilometer mit dem Auto, ` +
    `${formatEuro(KM_SATZ_DE.andere ?? 0)} mit Motorrad oder Roller. Arbeitest du dauerhaft beim selben Kunden, kann dort eine Betriebsstätte entstehen; dann zählen ` +
    "die Wege dorthin als „Wege zur Betriebsstätte“ mit der Entfernungspauschale, nicht mit dem Kilometersatz.",
  kurz: `${formatEuro(KM_SATZ_DE.pkw ?? 0)} je km mit dem Auto`,
};

export function fahrzeugLabel(anbieter: KilometergeldAnbieter, id: string): string {
  return anbieter.fahrzeuge.find((f) => f.id === id)?.label ?? id;
}

/** Einfache Strecke in Tausendsteln Kilometer: die Eingabe auf eine Nachkommastelle, wie sie an der Pauschale steht */
export function einfacheStrecke(km: number): Millis {
  return km > 0 ? Math.round(km * 10) * 100 : 0;
}

/** Gefahrene Strecke in Tausendsteln Kilometer: die einfache, bei hin und zurück doppelt */
export function fahrtStrecke(km: number, hinUndZurueck: boolean): Millis {
  const einfach = einfacheStrecke(km);
  return hinUndZurueck ? einfach * 2 : einfach;
}

export interface FahrtKilometergeld {
  /** Einfache Strecke in Tausendsteln Kilometer, wie sie an der Pauschale steht */
  einfach: Millis;
  /** Gefahrene Strecke in Tausendsteln Kilometer */
  strecke: Millis;
  satz: Cents;
  stand: string;
  /** Strecke mal Satz, kaufmännisch auf Cent gerundet wie eine Rechnungszeile */
  betrag: Cents;
}

/** Kilometergeld einer Fahrt; null, wenn der Anbieter für Datum und Fahrzeug keinen Satz hat */
export function fahrtKilometergeld(
  anbieter: KilometergeldAnbieter,
  fahrt: { datum: string; km: number; fahrzeug: string; hinUndZurueck: boolean },
): FahrtKilometergeld | null {
  const satz = anbieter.satz(fahrt.datum, fahrt.fahrzeug);
  if (!satz) return null;
  const strecke = fahrtStrecke(fahrt.km, fahrt.hinUndZurueck);
  return { einfach: einfacheStrecke(fahrt.km), strecke, satz: satz.satz, stand: satz.stand, betrag: lineAmount(strecke, satz.satz) };
}
