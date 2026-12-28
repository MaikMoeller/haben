import { depreciationSchedule, type ScheduleAsset, type ScheduleYear } from "./afa.ts";
import { additionParts, additionsIn, costUntil, hasSeparateAdditions, withFirstYearAdditions } from "./afa-nachtrag.ts";
import { afaJahr as wirtschaftsjahrVon } from "./afa-stufenplan.ts";
import { EBILANZ_KONTEN } from "./ebilanz.ts";
import type { Cents } from "./money.ts";
import type { Kontenrahmen } from "./posting.ts";

/* Anlagenspiegel für die E-Bilanz (ebilanz.ts ordnet die Anlagekonten den Positionen zu) */

/** Eine Zeile des Anlagenspiegels: Anschaffungskosten und AfA je Bilanzposition, brutto, Beträge positiv */
export interface AnlagenspiegelZeile {
  /** Bilanzposition unter bs.ass.fixAss, z. B. bs.ass.fixAss.tan.otherEquipm.passengerCars */
  position: string;
  akAnfang: Cents;
  zugaenge: Cents;
  /** Anschaffungskosten der Abgänge */
  abgaenge: Cents;
  afaAnfang: Cents;
  afaJahr: Cents;
  sonderAfa?: Cents;
  /** Kumulierte AfA der Abgänge */
  afaAbgaenge: Cents;
}

/**
 * Anlagenspiegel einer Anlage im Jahr aus ihrem Abschreibungsplan (afa.ts), brutto mit den Anschaffungskosten. Eine
 * übernommene Anlage bringt ihre Anschaffungskosten mit; die AfA vor der Übernahme ist der Unterschied zum Buchwert.
 * GWG und Sammelposten scheiden aus, sobald sie abgeschrieben sind, im Jahr der letzten AfA (übliche Darstellung, der
 * Buchwert ist dann 0); andere Anlagen bleiben bis zum Abgang. Nachträgliche Anschaffungskosten (#3938) sind Zugang ihres
 * Jahres, bei GWG und Sammelposten jeweils mit eigenem Ausscheiden. null: im Jahr nicht im Bestand.
 */
export function anlagenspiegelZeile(
  kontenrahmen: Kontenrahmen,
  eingabe: ScheduleAsset & { account: string },
  schedule: readonly ScheduleYear[],
  year: number,
): AnlagenspiegelZeile | null {
  const asset = { ...withFirstYearAdditions(eingabe), account: eingabe.account };
  if (asset.additions?.length && hasSeparateAdditions(asset.method)) {
    const teile = additionParts(asset).map((teil) => anlagenspiegelZeile(kontenrahmen, { ...teil, account: asset.account }, depreciationSchedule(teil), year));
    return teile.reduce((summe, teil) => (summe && teil ? addiert(summe, teil) : (summe ?? teil)), null);
  }
  const position = EBILANZ_KONTEN[kontenrahmen][asset.account]?.[0];
  if (!position) throw new Error(`Anlagekonto ${asset.account} hat keine Position in der E-Bilanz`);
  const start = wirtschaftsjahrVon(asset.opening?.date ?? asset.acquisitionDate, asset);
  const row = schedule.find((r) => r.year === year);
  const last = schedule.at(-1);
  const written = asset.method === "gwg" || asset.method === "sammelposten";
  // Abgang im Jahr: verkauft oder entnommen, bei GWG und Sammelposten auch das Jahr der letzten AfA
  const leaves =
    (asset.disposalDate && asset.method !== "sammelposten" ? wirtschaftsjahrVon(asset.disposalDate, asset) : null) ?? (written ? last?.year : null);
  if (year < start || (leaves != null && year > leaves)) return null;
  const cost = costUntil(asset, year);
  const zugaenge = (start < year || asset.opening ? 0 : asset.cost) + additionsIn(asset, year);
  const akAnfang = cost - zugaenge;
  const bookValueStart = row ? row.opening : 0;
  const afaJahr = (row?.depreciation ?? 0) + (row?.specialDepreciation ?? 0);
  const gone = leaves === year;
  return {
    position,
    akAnfang,
    zugaenge,
    abgaenge: gone ? cost : 0,
    afaAnfang: akAnfang - bookValueStart,
    afaJahr,
    ...(row?.specialDepreciation ? { sonderAfa: row.specialDepreciation } : {}),
    // Beim Abgang ist alles bis auf den Restbuchwert abgeschrieben; der Restbuchwert geht als Aufwand ab
    afaAbgaenge: gone ? cost - (row?.disposal ?? 0) : 0,
  };
}

const addiert = (a: AnlagenspiegelZeile, b: AnlagenspiegelZeile): AnlagenspiegelZeile => ({
  position: a.position,
  akAnfang: a.akAnfang + b.akAnfang,
  zugaenge: a.zugaenge + b.zugaenge,
  abgaenge: a.abgaenge + b.abgaenge,
  afaAnfang: a.afaAnfang + b.afaAnfang,
  afaJahr: a.afaJahr + b.afaJahr,
  afaAbgaenge: a.afaAbgaenge + b.afaAbgaenge,
});
