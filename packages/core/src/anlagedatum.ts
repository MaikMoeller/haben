import { datumDeutsch } from "./period.ts";

/**
 * Letzter Tag, den Haben an einer Anlage und an einem geleasten Fahrzeug annimmt (#3804). Ein vertipptes Jahr wie 9999
 * nähme die Anlage sonst aus allen Verzeichnissen; der Abschreibungsplan selbst endet spätestens 2200 (`planEnds`).
 */
export const LETZTES_ANLAGEDATUM = "2100-12-31";

/** Fehler am Feld für ein Datum nach `LETZTES_ANLAGEDATUM`, im Wortlaut von `DatumFeld`. Leer = in Ordnung. */
export const assetDateIssue = (date: string | null): string | null =>
  date && date > LETZTES_ANLAGEDATUM ? `Wähle einen Tag bis zum ${datumDeutsch(LETZTES_ANLAGEDATUM)}.` : null;
