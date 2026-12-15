import { isKapitalgesellschaft, type Rechtsform } from "./rechtsform.ts";

/*
 * Sphären einer steuerbegünstigten Körperschaft (#497): ideeller Bereich, Vermögensverwaltung (§ 14 Satz 3 AO),
 * Zweckbetriebe (§§ 65 bis 68 AO) und steuerpflichtige wirtschaftliche Geschäftsbetriebe (§ 14 Satz 1 und 2, § 64 AO).
 * Haben ordnet die Sphäre einer KOST1-Kostenstelle zu; die Buchungszeile trägt deren Kennung, und die Kanzlei bekommt im
 * DATEV-Export dieselbe Kennung, die Haben auswertet. Die Kennungen je Sphäre folgen dem abgestimmten Datenentwurf in #497:
 * 1 bis 4 für die vier Sphären, 31 bis 39 für weitere Zweckbetriebe und 41 bis 49 für weitere wirtschaftliche
 * Geschäftsbetriebe. 9 ist der Sammelposten für ungeklärte oder die ganze Körperschaft betreffende Positionen, keine Sphäre.
 */

export const SPHAEREN = {
  ideell: "Ideeller Bereich",
  vermoegensverwaltung: "Vermögensverwaltung",
  zweckbetrieb: "Zweckbetrieb",
  wirtschaftlich: "Wirtschaftlicher Geschäftsbetrieb",
} as const;

export type Sphaere = keyof typeof SPHAEREN;

export const SPHAERE_KEYS = Object.keys(SPHAEREN) as [Sphaere, ...Sphaere[]];

/** Auch der Sammelposten wird ausdrücklich zugeordnet. Eine alte Kennung 9 behält ihre bisherige Bedeutung. */
export const SPHAEREN_ZUORDNUNGEN = { ...SPHAEREN, sammelposten: "Sammelposten" } as const;
export type SphaerenZuordnung = keyof typeof SPHAEREN_ZUORDNUNGEN;
export const SPHAEREN_AUSWAHL = [...SPHAERE_KEYS, "sammelposten"] as const;

/**
 * Gruppen des Sphärenberichts: die vier Sphären, der Sammelposten, KOST1-Kennungen ohne Sphäre und Zeilen ohne KOST1.
 * Zusammen ergeben sie das Ergebnis der GuV.
 */
export const SPHAEREN_GRUPPEN = [...SPHAEREN_AUSWAHL, "ohneSphaere", "ohneZuordnung"] as const;

export type SphaerenGruppe = (typeof SPHAEREN_GRUPPEN)[number];

/** KOST1-Kennung des Sammelpostens: ausdrücklich keiner Sphäre zugeordnet, anders als ein leeres KOST1 */
export const SAMMELPOSTEN_KOST1 = "9";

const zehner = (basis: number) => Array.from({ length: 9 }, (_, i) => String(basis * 10 + i + 1));

/** Standardkennungen je Sphäre */
export const SPHAEREN_KENNUNGEN: Record<Sphaere, readonly string[]> = {
  ideell: ["1"],
  vermoegensverwaltung: ["2"],
  zweckbetrieb: ["3", ...zehner(3)],
  wirtschaftlich: ["4", ...zehner(4)],
};

const kennungen = (zuordnung: SphaerenZuordnung) => (zuordnung === "sammelposten" ? [SAMMELPOSTEN_KOST1] : SPHAEREN_KENNUNGEN[zuordnung]);

/** Die Kennungen einer Sphäre zum Lesen, etwa „3 oder 31 bis 39“ */
export function sphaerenKennungenText(sphaere: SphaerenZuordnung): string {
  const [erste, ...weitere] = kennungen(sphaere);
  return weitere.length === 0 ? erste! : `${erste} oder ${weitere[0]} bis ${weitere.at(-1)}`;
}

/** Fehler, wenn eine KOST1-Kennung nicht zur gewählten Sphäre passt; null = passt oder keine Sphäre */
export function sphaerenKennungProblem(code: string, sphaere: SphaerenZuordnung | null): string | null {
  if (sphaere === null) return null;
  const reserviert = SPHAEREN_AUSWAHL.find((gruppe) => kennungen(gruppe).includes(code));
  if (!reserviert || reserviert === sphaere) return null;
  if (code === SAMMELPOSTEN_KOST1) return `Die Kennung ${SAMMELPOSTEN_KOST1} ist der Sammelposten und gehört zu keiner Sphäre.`;
  return `Die Kennung ${code} ist für „${SPHAEREN_ZUORDNUNGEN[reserviert]}“ reserviert.`;
}

/** Gruppe einer KOST1-Kennung im Sphärenbericht: Sphäre der Kostenstelle, Sammelposten, Kennung ohne Sphäre oder keine Kennung */
export function sphaerenGruppe(code: string | null, sphaereJeKennung: ReadonlyMap<string, SphaerenZuordnung>): SphaerenGruppe {
  if (code === null) return "ohneZuordnung";
  return sphaereJeKennung.get(code) ?? "ohneSphaere";
}

/** Sphären gibt es vorerst nur für die GmbH und UG, die sie in den Einstellungen einschaltet (#497) */
export function sphaerenAktiv(firma: { rechtsform: Rechtsform; sphaeren: boolean }): boolean {
  return firma.sphaeren && isKapitalgesellschaft(firma.rechtsform);
}
