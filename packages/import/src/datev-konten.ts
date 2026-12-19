/* Kontenbereiche der DATEV-Standardkontenrahmen und Kontonummern im Buchungsstapel (datev.ts liest ihn) */

export type Kontenrahmen = "SKR03" | "SKR04";

/** Kontenbereiche der DATEV-Standardkontenrahmen für die Jahressummen; Grenzen jeweils einschließlich */
export const RANGES: Record<Kontenrahmen, { erloese: [number, number][]; aufwand: [number, number][]; ust: [number, number][]; vst: [number, number][] }> = {
  // SKR03: Klasse 8 Erlöse, Klassen 3 und 4 Wareneingang und betriebliche Aufwendungen
  SKR03: { erloese: [[8000, 8999]], aufwand: [[3000, 4999]], ust: [[1770, 1779]], vst: [[1570, 1579]] },
  // SKR04: Klasse 4 Erlöse, Klassen 5 und 6 Material und betriebliche Aufwendungen
  SKR04: { erloese: [[4000, 4999]], aufwand: [[5000, 6999]], ust: [[3800, 3809]], vst: [[1400, 1409]] },
};

/**
 * Die Konten mit Steuerautomatik, die Haben selbst bebucht (Beträge brutto), Steuersatz in Prozent; für die Importe von
 * BuchhaltungsButler, Accountable und den Archivbelegen aus sevDesk. Den Stapel einer Kanzlei rechnet datev-steuer.ts mit
 * allen Automatikkonten des Kontenrahmens.
 */
export const AUTOMATIC: Record<Kontenrahmen, Record<string, number>> = {
  SKR03: { "8400": 19, "8300": 7, "3400": 19, "3300": 7 },
  SKR04: { "4400": 19, "4300": 7, "5400": 19, "5300": 7 },
};

/** BU-Schlüssel mit Steuersatz in Prozent (2/3 Umsatzsteuer, 8/9 Vorsteuer) */
export const BU_RATES: Record<string, number> = { "2": 7, "3": 19, "8": 7, "9": 19 };

// Kein Buchungsjahr: die ersten vier Ziffern der Kontonummer
/** Sachkonten mit mehr als vier Stellen (z. B. 84000) auf die Kontonummer gekürzt */
export const shortAccount = (account: string) => (account.length > 4 ? account.slice(0, 4) : account);

/** Personenkonto: numerisch und länger als die Sachkontenlänge aus der Kopfzeile (Debitor oder Kreditor) */
export const isPersonenkonto = (account: string, accountLength: number) => /^\d+$/.test(account) && account.length > accountLength;

/**
 * Numerisches Sachkonto vierstellig wie im Kontenrahmen. DATEV schreibt Konten unter 1000 ohne führende Null, im Stapel wie
 * im Kontennachweis („320 Pkw“, #2595): aufgefüllt auf die Sachkontenlänge aus der Kopfzeile, dann gekürzt wie shortAccount.
 * Gespeichert bleibt die Nummer wie in der Datei.
 */
export const datevSachkonto = (account: string, accountLength: number) => shortAccount(account.padStart(accountLength, "0"));

/** Erlös-, Aufwands-, Umsatzsteuer- oder Vorsteuerkonto nach den Kontenbereichen; Personenkonten und alles andere null */
export function datevAccountKind(kontenrahmen: Kontenrahmen, account: string, accountLength: number): keyof (typeof RANGES)[Kontenrahmen] | null {
  if (!/^\d+$/.test(account) || isPersonenkonto(account, accountLength)) return null;
  const n = Number(datevSachkonto(account, accountLength));
  const ranges = RANGES[kontenrahmen];
  for (const k of ["erloese", "aufwand", "ust", "vst"] as const) {
    if (ranges[k].some(([from, to]) => n >= from && n <= to)) return k;
  }
  return null;
}
