import type { Cents } from "@haben/core";

/**
 * § 13b oder Erwerb aus dem Beleg, nur als Vorschlag; die Beträge bleiben wie auf dem Beleg. Ob er gilt und welcher Satz dann
 * statt 0 % steht, entscheidet applyFields in documents.ts (nicht bei einer eigenen Ausgangsrechnung).
 *
 * Kein Vorschlag, wenn der Beleg Steuer ausweist (§ 14a Abs. 5 UStG: bei § 13b keine); gefragt sind die gelesenen Zeilen,
 * eine Abrechnung ohne Aufteilung trägt keine Beträge. Auch eine Zeile ohne lesbaren Satz zählt (#2805), null ist eine
 * Steuer, die nicht lesbar ist. Eine Bauleistung im Inland (§ 13b Abs. 2 Nr. 4, #1934) kommt aus
 * Deutschland, die übrigen Fälle (EU-Ausland, Drittland, Erwerb) nicht.
 */
export function steuerbehandlungVorschlag<T extends string>(
  gelesen: T | null | undefined,
  betraege: readonly { tax: Cents | null }[],
  supplierUstId: string,
): T | null {
  if (!gelesen || betraege.some((a) => a.tax !== 0)) return null;
  const ausDeutschland = supplierUstId.startsWith("DE");
  const passtZumLand = gelesen === "bau" ? ausDeutschland || supplierUstId === "" : !ausDeutschland;
  return passtZumLand ? gelesen : null;
}
