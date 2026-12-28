/**
 * Zeitraum des DATEV-Exports, wie ihn Auswahl und Adresse schreiben („01“ bis „12“, „Q1“ bis „Q4“, leer = ganzes Jahr), als
 * Zeitraum der Saldenliste („m1“, „q1“, „jahr“); null = ungültig
 */
export function datevZeitraumZuArt(key: string): string | null {
  if (key === "") return "jahr";
  const match = /^(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(key);
  if (!match) return null;
  return match[1] ? `m${Number(match[1])}` : `q${match[2]}`;
}
