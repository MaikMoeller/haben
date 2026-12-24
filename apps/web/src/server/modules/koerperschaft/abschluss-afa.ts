import { afaVorSteuern, afaWas, type AbschlussAfaStand, type BestaetigteAfa } from "../../../lib/offene-afa.ts";
import type { Tx } from "../../db/index.ts";
import { afaBuchenStand, bookDepreciationInTx, offeneAfa } from "../buchhaltung/index.ts";
import { AbschlussError, closeYear, type AbschlussHinweis } from "../jahresabschluss/index.ts";
import { steuernAmErgebnis } from "./koerperschaft.ts";

/*
 * Fehlende AfA mit dem Jahresabschluss buchen (#3545). Steht hier und nicht im Jahresabschluss, weil es davon abhängt, ob
 * Steuern am Ergebnis hängen: Eine vorher gebuchte Rückstellung wäre danach falsch und nicht mehr zu ändern.
 */

/** Was an AfA fehlt und ob der Abschluss sie mitbuchen kann; null, wenn laut den offenen Punkten des Jahres keine fehlt */
export async function abschlussAfa(year: number, today: string, issues: readonly AbschlussHinweis[]): Promise<AbschlussAfaStand | null> {
  if (!issues.some((i) => i.afa)) return null;
  const stand = await afaBuchenStand(year, today);
  const laufend = issues.some((i) => i.laufend);
  const steuern = await steuernAmErgebnis(year);
  return { ...stand, steuern, mitAbschluss: stand.buchbar && !laufend && !steuern };
}

/** Wie closeYear; `afa` ist die in der Rückfrage bestätigte AfA, die in derselben Transaktion vorher gebucht wird */
export function closeYearMitAfa(actor: string, year: number, today: string, afa: BestaetigteAfa) {
  return closeYear(actor, year, today, (tx) => bucheBestaetigteAfa(tx, year, today, afa));
}

/**
 * Prüft erst nach dem Buchen, denn ab dann sperrt diese Transaktion die Audit-Kette und es kommt keine Buchung mehr
 * dazwischen: Weicht das Gebuchte von der Bestätigung ab, etwa durch eine Anlage oder einen Abgang aus einem zweiten Fenster, oder hängen
 * Steuern am Ergebnis, rollt der Fehler alles zurück.
 */
async function bucheBestaetigteAfa(tx: Tx, year: number, today: string, bestaetigt: BestaetigteAfa): Promise<void> {
  const geaendert = `Die offene AfA ${year} hat sich geändert. Lade die Seite neu und prüfe sie noch einmal.`;
  const offen = await offeneAfa(year, tx);
  if (offen.anlagen + offen.fahrzeuge === 0) throw new AbschlussError(geaendert);
  const { booked, vehicles, summe, restbuchwert } = await bookDepreciationInTx(tx, year, today);
  const wieBestaetigt =
    booked === bestaetigt.anlagen && vehicles === bestaetigt.fahrzeuge && summe === bestaetigt.summe && restbuchwert === bestaetigt.restbuchwert;
  if (!wieBestaetigt) throw new AbschlussError(geaendert);
  const steuern = await steuernAmErgebnis(year, tx);
  if (steuern) throw new AbschlussError(afaVorSteuern(afaWas(bestaetigt), steuern));
}
