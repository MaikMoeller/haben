/** Auch ein fehlendes Siegeldokument kann den Abgleich verhindern, ohne dass sich die Buchung geändert hat. */
export const ABSCHLUSS_NICHT_BESTAETIGT = "Haben kann den Jahresabschluss nicht bestätigen.";

/** Offener Punkt des Jahresabschlusses, soweit der Browser ihn liest; `afa` wie in AbschlussHinweis */
export interface Punkt {
  tone: string;
  afa?: true | undefined;
}

/** Was den Abschluss sperrt: jeder Fehler, außer der fehlenden AfA, wenn der Abschluss sie mitbucht (#3545) */
export function sperrendePunkte<P extends Punkt>({ issues, afaBuchen }: { issues: readonly P[]; afaBuchen: { mitAbschluss: boolean } | null }): P[] {
  return issues.filter((i) => i.tone === "fehler" && !(i.afa && afaBuchen?.mitAbschluss));
}
