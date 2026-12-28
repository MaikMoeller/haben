import { AssetError, depreciationSchedule, wirtschaftsjahrNummer, type ScheduleAsset, type ScheduleYear } from "@haben/core";
import type { Asset } from "./assets.ts";

/** Plan einer Anlage; `beginnMonat` ist der Beginn des Wirtschaftsjahres der Firma (#2880), die Jahre im Plan Wirtschaftsjahre */
export function scheduleInput(asset: Asset, { beginnMonat, herabsetzung = 0 }: { beginnMonat: number; herabsetzung?: number | undefined }): ScheduleAsset {
  return {
    beginnMonat,
    acquisitionDate: asset.acquisitionDate,
    cost: asset.cost - herabsetzung,
    method: asset.method,
    kind: asset.kind,
    usefulLifeMonths: asset.usefulLifeMonths,
    degressiveRate: asset.degressiveRate,
    linearFromYear: asset.linearFromYear,
    memoValue: asset.memoValue,
    opening: asset.openingDate ? { date: asset.openingDate, bookValue: asset.openingBookValue! } : null,
    disposalDate: asset.disposalDate,
    additions: asset.additions,
  };
}

type PlanOptionen = { beginnMonat: number; tax?: boolean; herabsetzung?: number | undefined };

/**
 * Plan bis mindestens untilYear: Mit Erinnerungswert hat jedes Jahr bis dahin seine Zeile mit 1 € Buchwert. Jahre sind
 * Wirtschaftsjahre mit Beginn `beginnMonat` (#2880). Lässt er sich nicht rechnen, ist er leer und `fehler` nennt den Grund.
 */
export function planDerAnlage(asset: Asset, untilYear: number, { beginnMonat, tax = false, herabsetzung = 0 }: PlanOptionen) {
  try {
    const schedule = depreciationSchedule(
      { ...scheduleInput(asset, { beginnMonat, herabsetzung: tax ? herabsetzung : 0 }), specialDepreciation: tax ? asset.specialDepreciation : undefined },
      untilYear,
    );
    return { schedule, fehler: null };
  } catch (error) {
    if (!(error instanceof AssetError || error instanceof RangeError)) throw error;
    // RangeError: Vor #3804 vertippte Tage (etwa im Jahr 9999) kann der Kalender nicht rechnen
    const fehler = error instanceof AssetError ? error.message : "Ein Datum der Anlage liegt außerhalb des Kalenders";
    return { schedule: [] as ScheduleYear[], fehler };
  }
}

/** Die Zeilen des Plans für Auswertungen; warum er leer ist, steht an der Anlage in `afaPlanFehler` (yearPlan, listAssets) */
export const scheduleOf = (asset: Asset, untilYear: number, optionen: PlanOptionen): ScheduleYear[] => planDerAnlage(asset, untilYear, optionen).schedule;

/** Ob die Anlage in diesem Wirtschaftsjahr zählt: schon angeschafft bzw. übernommen und nicht in einem früheren Jahr abgegangen */
export function zaehltImJahr({ method, acquisitionDate, openingDate, disposalDate }: Asset, year: number, beginnMonat: number): boolean {
  const start = openingDate ?? acquisitionDate;
  // Der Sammelposten läuft trotz Abgang weiter (§ 6 Abs. 2a Satz 3 EStG)
  const abgegangen = method !== "sammelposten" && disposalDate !== null && disposalDate >= start && wirtschaftsjahrNummer(disposalDate, beginnMonat) < year;
  return !abgegangen && wirtschaftsjahrNummer(start, beginnMonat) <= year;
}

/** Je Anlage mit nicht berechenbarem Plan Name und Grund, ohne Doppelte */
export const afaPlanFehlerListe = (assets: readonly { name: string; afaPlanFehler: string | null }[]): string[] => [
  ...new Set(assets.flatMap((a) => (a.afaPlanFehler ? [`„${a.name}“: ${a.afaPlanFehler}`] : []))),
];

/** Feld der Anlage EÜR und des Bilanzgewinns; ohne Fehler fehlt es, gespeicherte Stände bleiben gleich */
export function afaPlanFehlerFeld(assets: Parameters<typeof afaPlanFehlerListe>[0]): { afaPlanFehler?: string[] } {
  const fehler = afaPlanFehlerListe(assets);
  return fehler.length > 0 ? { afaPlanFehler: fehler } : {};
}
