import type { Zeitraum } from "./bwa-zeitraum.ts";
import { addDays } from "./holidays.ts";

/*
 * Kalenderjahr und Wirtschaftsjahr (#701). Jede Stelle mit Jahresbezug wählt eine der beiden Familien. Das Wirtschaftsjahr
 * ist der Zeitraum, für den die Firma regelmäßig Abschlüsse macht (§ 4a Abs. 1 Satz 2 Nr. 2 EStG, § 7 Abs. 4 Satz 1 KStG),
 * also ihr Geschäftsjahr; wo der Code Geschäftsjahr sagt, ist dasselbe gemeint.
 * Quellen: https://www.gesetze-im-internet.de/estg/__4a.html, https://www.gesetze-im-internet.de/kstg_1977/__7.html,
 * https://www.gesetze-im-internet.de/estdv_1955/__8b.html
 *
 * Die Einstellung entspricht den Firmendaten: Das Wirtschaftsjahr beginnt am 1. des Monats `beginnMonat` (Vorgabe
 * Januar). Das erste Wirtschaftsjahr beginnt am Gründungstag (§ 8b Satz 2 Nr. 1 EStDV), `company.founded_on` (Bedeutung bei
 * GmbH und UG: #2880); Daten davor gehören zu keinem Wirtschaftsjahr der Firma. Die Umstellung des Beginnmonats
 * (§ 8b Satz 2 Nr. 2 EStDV) kommt mit #2882.
 *
 * Ein Wirtschaftsjahr ist durch sein Ende (`bis`, den Abschlussstichtag) bestimmt. „Jahr“ ist das Kalenderjahr, in dem es
 * endet (§ 4a Abs. 2 Nr. 2 EStG, § 7 Abs. 4 Satz 2 KStG); in jedem Kalenderjahr endet höchstens eines.
 */

export interface WirtschaftsjahrEinstellung {
  /** Monat, in dem das Wirtschaftsjahr beginnt, 1–12 (company.wirtschaftsjahr_beginn) */
  beginnMonat: number;
  /** Gründungstag, Beginn des ersten Wirtschaftsjahres (company.founded_on) */
  gruendung?: string | null;
}

export interface Wirtschaftsjahr extends Zeitraum {
  /** Kalenderjahr des Endes */
  jahr: number;
  /** „2026“, wenn Beginn und Ende im selben Kalenderjahr liegen, sonst „2025/26“ */
  bezeichnung: string;
  /** Kürzer als zwölf Monate: bei Gründung */
  rumpf: boolean;
}

/** Firma mit Kalenderjahr als Wirtschaftsjahr, ohne Gründungstag */
export const WIRTSCHAFTSJAHR_KALENDERJAHR: WirtschaftsjahrEinstellung = { beginnMonat: 1 };

const pad = (n: number) => String(n).padStart(2, "0");
// Jahr vierstellig wie in einem ISO-Datum: Das Datumsfeld meldet beim Tippen Zwischenstände wie 0002-01-02
const iso = (jahr: number, monat: number, tag: number) => `${String(jahr).padStart(4, "0")}-${pad(monat)}-${pad(tag)}`;
const teile = (datum: string) => datum.split("-").map(Number) as [number, number, number];

/** Kalenderjahr eines ISO-Datums */
export const kalenderjahr = (datum: string): number => teile(datum)[0];

/** Das Kalenderjahr `jahr` vom 01.01. bis 31.12.: für alles, was nach Kalenderjahr rechnet (Umsatzsteuer, Lohn, Nummernkreise) */
export const kalenderjahrZeitraum = (jahr: number): Zeitraum => ({ von: iso(jahr, 1, 1), bis: iso(jahr, 12, 31) });

/**
 * Der Abschlussstichtag `jahre` Jahre vor oder nach `stichtag`. Ein Wirtschaftsjahr endet an einem Monatsende, also auch
 * dieser: 28.02.2027 → 29.02.2028.
 */
export function stichtagVerschoben(stichtag: string, jahre: number): string {
  const [j, m] = teile(stichtag);
  return addDays(m === 12 ? iso(j + jahre + 1, 1, 1) : iso(j + jahre, m + 1, 1), -1);
}

/** Ein gültiges ISO-Datum JJJJ-MM-TT */
const istDatum = (datum: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(datum) && !Number.isNaN(Date.parse(datum)) && new Date(datum).toISOString().slice(0, 10) === datum;

function pruefeMonat(beginnMonat: number): void {
  if (!Number.isInteger(beginnMonat) || beginnMonat < 1 || beginnMonat > 12) {
    throw new RangeError(`Beginnmonat ${beginnMonat} liegt nicht zwischen 1 und 12.`);
  }
}

/** Prüft die Einstellung: Beginnmonat 1–12, Gründungstag ein Datum */
export function pruefeWirtschaftsjahrEinstellung({ beginnMonat, gruendung }: WirtschaftsjahrEinstellung): void {
  pruefeMonat(beginnMonat);
  if (gruendung != null && !istDatum(gruendung)) throw new RangeError(`Gründungstag ${gruendung} ist kein Datum.`);
}

function bezeichnung(von: string, bis: string): string {
  const a = kalenderjahr(von);
  const b = kalenderjahr(bis);
  return a === b ? String(b) : `${a}/${String(b % 100).padStart(2, "0")}`;
}

/** Das Wirtschaftsjahr, zu dem ein Datum gehört */
export function wirtschaftsjahrZu(datum: string, einstellung: WirtschaftsjahrEinstellung): Wirtschaftsjahr {
  pruefeWirtschaftsjahrEinstellung(einstellung);
  if (!istDatum(datum)) throw new RangeError(`${datum} ist kein Datum.`);
  const { gruendung } = einstellung;
  if (gruendung && datum < gruendung) throw new RangeError(`${datum} liegt vor der Gründung am ${gruendung}.`);
  const { beginnMonat } = einstellung;
  const [j, m] = teile(datum);
  const startJahr = m >= beginnMonat ? j : j - 1;
  const regulaerVon = iso(startJahr, beginnMonat, 1);
  const bis = addDays(iso(startJahr + 1, beginnMonat, 1), -1);
  const von = gruendung && gruendung > regulaerVon ? gruendung : regulaerVon;
  return { von, bis, jahr: kalenderjahr(bis), bezeichnung: bezeichnung(von, bis), rumpf: von !== regulaerVon };
}

/**
 * Nur das Jahr des Wirtschaftsjahres, wie `wirtschaftsjahrZu(…).jahr` ohne Gründungstag, aber ohne dessen letzten Tag zu
 * bilden: Der ist im Jahr 9999 kein ISO-Datum mehr, und eine Anlage mit vertipptem Jahr hielte alle Verzeichnisse auf (#3804).
 */
export function wirtschaftsjahrNummer(datum: string, beginnMonat: number): number {
  pruefeMonat(beginnMonat);
  if (!istDatum(datum)) throw new RangeError(`${datum} ist kein Datum.`);
  const [j, m] = teile(datum);
  return beginnMonat > 1 && m >= beginnMonat ? j + 1 : j;
}

/** Das Wirtschaftsjahr „jahr“ (Kalenderjahr seines Endes); null, wenn darin keines endet (Gründung nach dem Ende) */
export function wirtschaftsjahr(jahr: number, einstellung: WirtschaftsjahrEinstellung): Wirtschaftsjahr | null {
  pruefeWirtschaftsjahrEinstellung(einstellung);
  const { beginnMonat, gruendung } = einstellung;
  const bis = addDays(iso(beginnMonat === 1 ? jahr + 1 : jahr, beginnMonat, 1), -1);
  if (gruendung && bis < gruendung) return null;
  return wirtschaftsjahrZu(bis, einstellung);
}

/** Das Wirtschaftsjahr mit diesem Abschlussstichtag; null, wenn an dem Tag keines endet */
export function wirtschaftsjahrBis(stichtag: string, einstellung: WirtschaftsjahrEinstellung): Wirtschaftsjahr | null {
  pruefeWirtschaftsjahrEinstellung(einstellung);
  if (!istDatum(stichtag)) throw new RangeError(`${stichtag} ist kein Datum.`);
  if (einstellung.gruendung && stichtag < einstellung.gruendung) return null;
  const wj = wirtschaftsjahrZu(stichtag, einstellung);
  return wj.bis === stichtag ? wj : null;
}
