import { assetDateIssue } from "./anlagedatum.ts";
import type { Millis } from "./invoice.ts";
import { taxOf, type BasisPoints, type Cents } from "./money.ts";
import { ACCOUNTS, type Kontenrahmen, type PostingLine } from "./posting.ts";
import { kalenderjahr } from "./wirtschaftsjahr.ts";

/**
 * Private Nutzung eines Firmenwagens nach der Listenpreismethode (§ 6 Abs. 1 Nr. 4 Satz 2 EStG):
 * je Monat 1 % des inländischen Bruttolistenpreises bei Erstzulassung, bei Elektro- und Hybridautos
 * 1 % seiner Hälfte oder seines Viertels, jeweils abgerundet auf volle 100 €. Der Satz hängt am
 * Antrieb: 1 % (Verbrenner), 0,5 % (begünstigter Plug-in-Hybrid, Elektro über der Preisgrenze),
 * 0,25 % (Elektro bis zur Preisgrenze). Mit 1 % mindern Elektroautos, angeschafft vor 2019, und Plug-in-Hybride,
 * angeschafft vor 2023, den Listenpreis um den Batterieabschlag (Nachteilsausgleich, Satz 2 Nr. 1).
 *
 * Umsatzsteuer: unentgeltliche Wertabgabe (§ 3 Abs. 9a UStG). Bemessung ist 1 % des vollen
 * Listenpreises abzüglich 20 % für Kosten ohne Vorsteuer, auch bei Elektro- und Hybridautos;
 * die Ermäßigung gilt nur für die Einkommensteuer.
 */
export const CAR_DRIVES = {
  verbrenner: "Verbrenner",
  // Ob er begünstigt ist (0,5 %) oder nicht (1 %), zeigt der Satz
  hybrid: "Plug-in-Hybrid",
  elektro: "Elektro",
} as const;

export type CarDrive = keyof typeof CAR_DRIVES;
export const CAR_DRIVE_KEYS = Object.keys(CAR_DRIVES) as [CarDrive, ...CarDrive[]];

/** Monatlicher Satz in Hundertstel Prozent: 100 = 1 %, 50 = 0,5 %, 25 = 0,25 % */
export type PrivateUseRate = BasisPoints & (100 | 50 | 25);

/** Der Satz zum Anzeigen, für jeden Satz (satisfies); als Schlüssel taugt PrivateUseRate mit seiner Einheit nicht */
export const PRIVATE_USE_RATE_LABELS: Readonly<Record<number, string>> = { 100: "1 %", 50: "0,5 %", 25: "0,25 %" } satisfies Record<100 | 50 | 25, string>;

export interface CarPrivateUse {
  /** Nur am Fahrrad gesetzt; Pkw-Angaben aus der Zeit vor #530 haben das Feld nicht */
  vehicle?: undefined;
  /** Bruttolistenpreis inklusive Sonderausstattung und Umsatzsteuer, in Cent */
  listPrice: Cents;
  drive: CarDrive;
  rate: PrivateUseRate;
  /**
   * Umsatzsteuer auf die Privatnutzung. Anlage: aus, wenn beim Kauf keine Vorsteuer gezogen wurde oder bei
   * Kleinunternehmern. Gemietetes oder geleastes Fahrzeug (#3085): die gespeicherte Wahl; Monate als Kleinunternehmer
   * rechnen trotzdem ohne (privateUseForYear in apps/web).
   */
  vat: boolean;
  /** Nur wo batteryOffered gilt; ohne (etwa bei gemieteter Batterie, BMF vom 05.11.2021 Rdnr. 9) kein Abschlag */
  battery?: CarBattery;
}

/** Batterie eines Elektro- oder Hybridautos für den Abschlag (#3132) */
export interface CarBattery {
  /** Kapazität in kWh, in Tausendsteln, also in Wh (25,4 kWh = 25_400); Feld 22 der Zulassungsbescheinigung Teil 1 */
  capacity: Millis;
  /** Jahr der Erstzulassung; beim Neuwagen das Jahr der Anschaffung, beim Gebrauchtwagen bestimmt es den Abschlag */
  firstRegistrationYear: number;
}

/**
 * Fahrrad oder E-Bike ohne Kennzeichen-, Versicherungs- und Führerscheinpflicht (UStAE 15.24 Abs. 1), eine Anlage der Art
 * „Sonstige Transportmittel“ (#530). Die private Nutzung bleibt für die Einkommensteuer außer Ansatz (§ 6 Abs. 1 Nr. 4
 * Satz 6 EStG, bis 2030 nach § 52 Abs. 12 EStG), für die Umsatzsteuer nicht (UStAE 15.24 Abs. 2 Satz 1). Bemessung
 * hilfsweise nach der 1-%-Regelung, ein Fahrtenbuch geht nicht (Abs. 2 Sätze 2 und 3; BMF vom 07.02.2022, III C 2 -
 * S 7300/19/10004 :001, Abschnitt II). Die verweist auf 15.23 Abs. 5 Satz 4 Nr. 1, gilt also bei mehr als 50 %
 * betrieblicher Nutzung; das fragt Haben nicht ab (docs/anlagen.md).
 */
export interface BikePrivateUse {
  vehicle: "fahrrad";
  /**
   * Unverbindliche Preisempfehlung bei Inbetriebnahme inklusive Umsatzsteuer, in Cent, an der Stelle des Listenpreises.
   * So steht es nur für Fahrräder an das Personal (UStAE 15.24 Abs. 3 Satz 3; Ländererlasse vom 09.01.2020, BStBl I
   * S. 174, Rn. 1); für den Unternehmer selbst eine Auslegung, offen in #530.
   */
  listPrice: Cents;
  vat: boolean;
  /** Pauschaler Abschlag von 20 % für Kosten ohne Vorsteuer; eine Kann-Regel (UStAE 15.23 Abs. 5 Satz 4 Nr. 1 Buchst. a Satz 3) */
  withCostDeduction: boolean;
}

/** Privatnutzung an einer Anlage: Firmenwagen (Art „Fahrzeug“) oder Fahrrad (Art „Sonstige Transportmittel“) */
export type PrivateUse = CarPrivateUse | BikePrivateUse;

/** Preisgrenze für 0,25 % bei Elektroautos, nach Anschaffungsdatum */
export function electricPriceLimit(acquisitionDate: string): Cents {
  if (acquisitionDate < "2024-01-01") return 6_000_000;
  if (acquisitionDate < "2025-07-01") return 7_000_000;
  return 10_000_000;
}

/** Vorschlag für den Satz; Bruchteile nur für Anschaffungen 2019 bis 2030 (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 2 bis 5 EStG) */
export function suggestedPrivateUseRate(drive: CarDrive, listPrice: Cents, acquisitionDate: string): PrivateUseRate {
  if (drive === "verbrenner" || acquisitionDate < "2019-01-01" || acquisitionDate >= "2031-01-01") return 100;
  if (drive === "hybrid") return 50;
  return listPrice <= electricPriceLimit(acquisitionDate) ? 25 : 50;
}

/**
 * Das Viertel galt 2019 noch nicht (§ 52 Abs. 12 Satz 4 EStG, BMF vom 05.11.2021, Rdnr. 12, Beispiel 5).
 * Bei einer Übernahme zählt erst die Zeit ab dem ersten Tag in Haben, bei einem Beleg für die Preisgrenze die Lieferung.
 */
export function privateUseRateForAsset(
  drive: CarDrive,
  listPrice: Cents,
  asset: { acquisitionDate: string; openingDate: string | null; disposalDate: string | null },
  acquisitionDate = asset.acquisitionDate,
) {
  const rate = suggestedPrivateUseRate(drive, listPrice, acquisitionDate);
  const includes2019 = rate === 25 && acquisitionDate < "2020-01-01" && (asset.openingDate || asset.acquisitionDate) < "2020-01-01";
  const only2019 = includes2019 && asset.disposalDate && asset.disposalDate < "2020-01-01";
  return { suggestion: only2019 ? (50 as const) : rate, includes2019 };
}

/**
 * Batterieabschlag nur für Fahrzeuge, die vor 2023 angeschafft wurden und keinen Bruchteil bekommen (§ 6 Abs. 1 Nr. 4
 * Satz 2 Nr. 1 EStG, BMF vom 05.11.2021 Rdnr. 7 Satz 1): mit 1 %. Ein Elektroauto, angeschafft 2019 bis 2022, fällt immer
 * unter Nr. 2, 3 oder 4, bekommt ihn also nur vor 2019, ein Plug-in-Hybrid vor 2023
 */
export function batteryOffered(drive: CarDrive, rate: PrivateUseRate, acquisitionDate: string): boolean {
  const until = drive === "elektro" ? "2019-01-01" : "2023-01-01";
  return drive !== "verbrenner" && rate === 100 && acquisitionDate !== "" && acquisitionDate < until;
}

/**
 * Abschlag für das Batteriesystem nach dem Jahr J, beim Neuwagen dem der Anschaffung, beim Gebrauchtwagen dem der
 * Erstzulassung (BMF vom 05.11.2021, Rdnr. 7 mit Tabelle): je kWh
 * 500 € − 50 € × (J − 2013), höchstens 10.000 € − 500 € × (J − 2013); 2013 und früher wie 2013
 */
export function batteryDeduction(battery: CarBattery): Cents {
  const years = Math.max(0, battery.firstRegistrationYear - 2013);
  // Cent je kWh mal Wh durch 1.000; ein Vielfaches von 50 € je kWh ergibt immer ganze Cent
  const perKwh = 50_000 - 5_000 * years;
  return Math.min((battery.capacity * perKwh) / 1_000, 1_000_000 - 50_000 * years);
}

/** Fehler einer Batterie zur Anschaffung, null wenn sie passt; ohne Batterie immer null */
export function batteryIssue(use: CarPrivateUse, acquisitionDate: string): string | null {
  if (!use.battery) return null;
  if (!batteryOffered(use.drive, use.rate, acquisitionDate))
    return "Batterieabschlag nur mit 1 % für Elektroautos, angeschafft vor 2019, und Plug-in-Hybride, angeschafft vor 2023";
  if (use.battery.firstRegistrationYear > kalenderjahr(acquisitionDate)) return "Die Erstzulassung kann nicht nach der Anschaffung liegen";
  return null;
}

/** Listenpreis oder sein Bruchteil, abgerundet auf volle 100 € */
export function roundedListPrice(listPrice: Cents): Cents {
  return Math.floor(listPrice / 10_000) * 10_000;
}

export interface PrivateUseMonth {
  /** Entnahme für die Einkommensteuer */
  withdrawal: Cents;
  /** Bemessungsgrundlage der Umsatzsteuer (Kz 81) */
  vatBase: Cents;
  vat: Cents;
}

export function privateUseMonth(use: PrivateUse): PrivateUseMonth {
  if (use.vehicle === "fahrrad") return bikePrivateUseMonth(use);
  // Erst der Bruchteil des Listenpreises (rate / 100: ganz, die Hälfte, ein Viertel) oder bei 1 % der Listenpreis abzüglich
  // des Batterieabschlags, dann auf volle 100 € abrunden, davon 1 % (BMF vom 05.11.2021, Rdnr. 8, 12 und Beispiele 1 und 5);
  // 0,25 % des abgerundeten Listenpreises wären bis zu 0,75 € mehr
  const deduction = use.battery ? batteryDeduction(use.battery) : 0;
  const withdrawal = roundedListPrice(Math.max(0, Math.floor((use.listPrice * use.rate) / 100) - deduction)) / 100;
  // 1 % des vollen Listenpreises abzüglich 20 % = 0,8 %
  const price = roundedListPrice(use.listPrice);
  const vatBase = use.vat ? Math.round((price * 8) / 1_000) : 0;
  return { withdrawal, vatBase, vat: taxOf(vatBase, 1900) };
}

/**
 * Fahrrad: keine Entnahme; Umsatzsteuer auf 1 % der auf volle 100 € abgerundeten Preisempfehlung (Abrunden wie beim
 * Listenpreis, BMF vom 18.11.2009, BStBl I S. 1326, Rz. 10, und für das Personal UStAE 15.24 Abs. 3 Satz 3), mit Abschlag
 * 0,8 %. Das Ergebnis ist netto, die Umsatzsteuer kommt mit dem allgemeinen Satz hinzu (UStAE 15.23 Abs. 5 Satz 4 Nr. 1
 * Buchst. a Satz 4).
 */
function bikePrivateUseMonth(use: BikePrivateUse): PrivateUseMonth {
  const price = roundedListPrice(use.listPrice);
  const vatBase = use.vat ? Math.round((price * (use.withCostDeduction ? 8 : 10)) / 1_000) : 0;
  return { withdrawal: 0, vatBase, vat: taxOf(vatBase, 1900) };
}

/**
 * Monate eines Jahres (1–12), in denen die Pauschale anfällt: ab dem Monat der Anschaffung bzw. der
 * Übernahme bis einschließlich des Abgangsmonats. Angefangene Monate zählen voll.
 */
export function privateUseMonths(car: { acquisitionDate: string; openingDate?: string | null; disposalDate?: string | null }, year: number): number[] {
  const startDate = car.openingDate && car.openingDate > car.acquisitionDate ? car.openingDate : car.acquisitionDate;
  const start = Number(startDate.slice(0, 4)) * 12 + Number(startDate.slice(5, 7)) - 1;
  const end = car.disposalDate ? Number(car.disposalDate.slice(0, 4)) * 12 + Number(car.disposalDate.slice(5, 7)) - 1 : Infinity;
  return Array.from({ length: 12 }, (_, i) => i + 1).filter((m) => {
    const index = year * 12 + m - 1;
    return index >= start && index <= end;
  });
}

/**
 * „In Haben ab“ eines gemieteten oder geleasten Fahrzeugs (#3085): leer oder ein Monatserster nach dem Beginn des
 * Leasings. Ab diesem Monat rechnet Haben die Privatnutzung (privateUseMonths mit openingDate); ein anderer Tag zählte
 * seinen Monat voll mit. Leer = in Ordnung, wie in der Prüfung leased_vehicles_opening_date der Datenbank.
 */
function vehicleOpeningDateIssue(openingDate: string | null, leaseStart: string): string | null {
  if (!openingDate) return null;
  if (!openingDate.endsWith("-01")) return "„In Haben ab“ ist ein Monatserster.";
  if (leaseStart && openingDate <= leaseStart) return "„In Haben ab“ liegt nach „Leasing ab“; sonst lass das Feld leer.";
  return null;
}

/**
 * Die Daten eines gemieteten oder geleasten Fahrzeugs je Feld, für Formular und Server gleich (#3085). Leer ist ""
 * oder null; jeder Tag geht bis Ende 2100 (#3804). Ohne Beginn (Formular noch leer) prüft das Ende nur gegen „In Haben ab“, und das nur, wenn dieses stimmt.
 */
export function leasedVehicleDateIssues(v: { leaseStart: string; openingDate: string | null; leaseEnd: string | null }): {
  leaseStart: string | null;
  openingDate: string | null;
  leaseEnd: string | null;
} {
  const openingDate = assetDateIssue(v.openingDate) ?? vehicleOpeningDateIssue(v.openingDate || null, v.leaseStart);
  const endBeforeStart = Boolean(v.leaseEnd && v.leaseStart && v.leaseEnd < v.leaseStart);
  const endBeforeOpening = Boolean(v.leaseEnd && v.openingDate && openingDate === null && v.leaseEnd < v.openingDate);
  const orderIssue = endBeforeStart ? "Das Ende liegt vor dem Beginn." : endBeforeOpening ? "Das Ende liegt vor „In Haben ab“." : null;
  return { leaseStart: assetDateIssue(v.leaseStart), openingDate, leaseEnd: assetDateIssue(v.leaseEnd) ?? orderIssue };
}

/** Erlöskonten der Kfz-Nutzung. Vor dem Echtbetrieb mit dem Steuerberater abgleichen. */
export const PRIVATE_USE_ACCOUNTS = {
  SKR03: { mitUst: "8921", ohneUst: "8924" },
  SKR04: { mitUst: "4645", ohneUst: "4639" },
} as const;

export const PRIVATE_USE_ACCOUNT_NAMES: Record<Kontenrahmen, Record<string, string>> = {
  SKR03: {
    "8921": "Verwendung von Gegenständen außerhalb des Unternehmens 19 % USt (Kfz-Nutzung)",
    "8924": "Verwendung von Gegenständen außerhalb des Unternehmens ohne USt (Kfz-Nutzung)",
  },
  SKR04: {
    "4645": "Verwendung von Gegenständen außerhalb des Unternehmens 19 % USt (Kfz-Nutzung)",
    "4639": "Verwendung von Gegenständen außerhalb des Unternehmens ohne USt (Kfz-Nutzung)",
  },
};

/**
 * Buchung eines Monats: Privatentnahmen an Erlöse aus Kfz-Nutzung (mit USt bis zur Höhe der
 * Bemessungsgrundlage, der Rest ohne USt) und Umsatzsteuer. Die Kennzahl 81 rechnet Haben aus der
 * Bemessungsgrundlage, nicht aus dem Erlöskonto, weil sie bei Elektroautos über der Entnahme liegt.
 * Dann trägt die Erlöszeile keinen Steuerschlüssel, denn 19 % auf ihren Betrag ergäben nicht die gebuchte Steuer. Beim
 * Fahrrad ist die Entnahme 0: Es bleibt Privatentnahmen an Umsatzsteuer.
 */
export function privateUsePosting(month: PrivateUseMonth, kontenrahmen: Kontenrahmen): PostingLine[] {
  const accounts = ACCOUNTS[kontenrahmen];
  const revenue = PRIVATE_USE_ACCOUNTS[kontenrahmen];
  const withVat = Math.min(month.withdrawal, month.vatBase);
  const lines: PostingLine[] = [
    { account: accounts.privatentnahmen, debit: month.withdrawal + month.vat, credit: 0, taxCode: null },
    { account: revenue.mitUst, debit: 0, credit: withVat, taxCode: withVat === month.vatBase ? "USt19" : null },
    { account: revenue.ohneUst, debit: 0, credit: month.withdrawal - withVat, taxCode: null },
    { account: accounts.ust[1900], debit: 0, credit: month.vat, taxCode: "USt19" },
  ];
  return lines.filter((line) => line.debit !== 0 || line.credit !== 0);
}
