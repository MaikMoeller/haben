/**
 * DATEV-Buchungsstapel (EXTF 21, Version 13). Auf Automatikkonten verhindert BU 40 eine zweite Steuer.
 * Für Bruttozeilen und selbst geschuldete Steuer gilt der Schlüssel aus datev-brutto.ts bzw. datev-export-steuer.ts.
 */

import { ACCOUNTS, ertragKontenMitAutomatik, voucherField, type Cents } from "@haben/core";
import { type BruttoZeile, bruttoZeilen } from "./datev-brutto.ts";
import { bekaemeFremdeKennung, kostenstellencode } from "./datev-kost.ts";

export interface DatevExportLine {
  account: string;
  taxCode?: string | null;
  debit: Cents;
  credit: Cents;
  kost1?: string | null;
  kost2?: string | null;
}

export interface DatevExportEntry {
  /** Verweis der Gegenbuchung auf die Ursprungsbuchung */
  reversesId?: string | null;
  /** JJJJ-MM-TT */
  date: string;
  description: string;
  /** Notiz zur Direktbuchung (#2438), im Buchungstext hinter der Beschreibung */
  note?: string | null;
  /** Belegfeld 1, z. B. die Rechnungsnummer */
  voucher: string;
  lines: DatevExportLine[];
  /** Festgeschrieben in Haben */
  locked: boolean;
  /** Direkt als sonstiger betrieblicher Ertrag gebucht: Bruttozeile mit Steuerschlüssel (#2347) */
  sonstigerErtrag?: boolean;
  /** Buchung einer Anlage (Eröffnung, Abschreibung, Abgang, Entnahme): Das GWG-Konto ist dort Bestand */
  anlage?: boolean;
}

export interface DatevExportHeader {
  beraterNr: string;
  mandantNr: string;
  /** JJJJ-MM-TT */
  fiscalYearStart: string;
  dateFrom: string;
  dateTo: string;
  description: string;
  kontenrahmen: "SKR03" | "SKR04";
  /** Zeitpunkt der Erzeugung */
  createdAt: Date;
}

export interface DatevBookingRow {
  generalReversal: boolean;
  amount: Cents;
  side: "S" | "H";
  account: string;
  contraAccount: string;
  buKey: string;
  kost1: string | null;
  kost2: string | null;
  date: string;
  voucher: string;
  text: string;
  locked: boolean;
}

/**
 * Erlöskonten mit Umsatzsteuer-Automatik (AM) in den DATEV-Standardkontenrahmen, die Haben bebucht: Erlöse 19 % und 7 %,
 * die Sachentnahme (Entnahme durch den Unternehmer für Zwecke außerhalb des Unternehmens (Waren) 19 % bzw. 7 % USt) und die
 * private Kfz-Nutzung mit Umsatzsteuer (Verwendung von Gegenständen … 19 % USt (Fahrzeug-Nutzung)). Das Konto der
 * Kfz-Nutzung ohne Umsatzsteuer (SKR03 8924, SKR04 4639) ist ein KU-Konto ohne Automatik. SKR04 4630 („Verwendung von
 * Gegenständen … 7 % USt“, ebenfalls AM) trägt Sachentnahmen 7 %, die Haben vor #598 dort gebucht hat. Die Entnahme einer
 * Anlage (#1970) und ihr Verkauf per Rechnung mit 19 % (#2022) buchen auf „Erlöse aus Verkäufen Sachanlagevermögen 19 % USt“
 * bei Buchgewinn bzw. Buchverlust (SKR03 8820/8801, SKR04 4845/6885, AM); die Konten ohne USt (8829/8800, 4849/6889) haben
 * keine Automatik. Die steuerfreien Verkaufskonten nach § 4 Nr. 1a und 1b UStG (SKR03 8827/8828, SKR04 4844/4848) sind
 * AM-Konten ohne Steuer: Wie bei den Erlösen aus Ausfuhr und innergemeinschaftlicher Lieferung (8120/8125 bzw. 4120/4125)
 * rechnet DATEV dort keine Steuer heraus und ordnet nur die Kennzahl zu, deshalb kein BU 40; ebenso auf „Erlöse 0 % USt“
 * (SKR03 8290, SKR04 4290, Kz 87, § 12 Abs. 3 UStG, #3407). Ein Verkauf zu 7 %, steuerfrei nach § 4 Nr. 2 bis 7 und
 * Nr. 8 ff., nach § 13b, ins Drittland oder nicht steuerbar bleibt auf dem normalen Erlöskonto. Dazu die Automatikkonten für
 * eigene Erlöskonten (#1281). Quelle: DATEV-Kontenrahmen SKR03 Art.-Nr. 11174 und SKR04 Art.-Nr. 11175, gültig für 2026.
 */
export const DATEV_AUTOMATIC_ACCOUNTS: Record<DatevExportHeader["kontenrahmen"], ReadonlySet<string>> = {
  SKR03: new Set(["8400", "8300", "8910", "8915", "8921", "8820", "8801", ...ertragKontenMitAutomatik("SKR03")]),
  SKR04: new Set(["4400", "4300", "4620", "4610", "4630", "4645", "4845", "6885", ...ertragKontenMitAutomatik("SKR04")]),
};

/** Mindestens so viel vom Buchungstext bleibt vor einer Notiz stehen */
const BESCHREIBUNG_MINDESTENS = 30;

/**
 * „Buchungstext · Notiz“ (#2438). Passt beides nicht ins Feld, weicht zuerst das Ende des Buchungstexts, damit sein Anfang
 * und die Notiz stehen bleiben; erst ab 30 Zeichen wird die Notiz gekürzt.
 */
function buchungstext(description: string, note: string | null | undefined): string {
  if (!note) return description;
  const trenner = " · ";
  const platz = BUCHUNGSTEXT_LENGTH - trenner.length - note.length;
  return `${description.slice(0, Math.max(BESCHREIBUNG_MINDESTENS, platz))}${trenner}${note}`.slice(0, BUCHUNGSTEXT_LENGTH);
}

type Satzseite = Pick<BruttoZeile, "account" | "kost1" | "kost2" | "buKey">;

function buchungssatz(
  entry: DatevExportEntry,
  kontenrahmen: DatevExportHeader["kontenrahmen"],
  debit: Satzseite,
  credit: Satzseite,
  amount: Cents,
): DatevBookingRow {
  const automatic = DATEV_AUTOMATIC_ACCOUNTS[kontenrahmen];
  // Die Zeile mit Schlüssel steht im Gegenkonto, auch bei Erstattung oder Gegenbuchung. Leer heißt Automatik.
  const tauschen = debit.buKey !== undefined;
  const schluessel = debit.buKey ?? credit.buKey;
  return {
    amount,
    side: tauschen ? "H" : "S",
    account: tauschen ? credit.account : debit.account,
    contraAccount: tauschen ? debit.account : credit.account,
    buKey: schluessel !== "" && (automatic.has(debit.account) || automatic.has(credit.account)) ? "40" : (schluessel ?? ""),
    kost1: kostenstellencode("KOST1", debit.kost1, credit.kost1, entry.description),
    kost2: kostenstellencode("KOST2", debit.kost2, credit.kost2, entry.description),
    date: entry.date,
    voucher: entry.voucher,
    text: buchungstext(entry.description, entry.note),
    locked: entry.locked,
    generalReversal: entry.reversesId != null,
  };
}

/**
 * Zerlegt eine ausgeglichene Buchung in Buchungssätze. Soll- und Habenzeilen werden der Größe nach
 * gegeneinander verrechnet; jede Zeile landet so vollständig bei ihrem Konto.
 */
export function splitEntry(entry: DatevExportEntry, kontenrahmen: DatevExportHeader["kontenrahmen"]): DatevBookingRow[] {
  const lines = bruttoZeilen(entry, kontenrahmen);
  const debits = lines.filter((l) => l.debit > 0).map(({ account, debit, kost1, kost2, buKey }) => ({ account, rest: debit, kost1, kost2, buKey }));
  const credits = lines.filter((l) => l.credit > 0).map(({ account, credit, kost1, kost2, buKey }) => ({ account, rest: credit, kost1, kost2, buKey }));
  const sumDebit = debits.reduce((s, l) => s + l.rest, 0);
  const sumCredit = credits.reduce((s, l) => s + l.rest, 0);
  if (sumDebit !== sumCredit) throw new Error(`Buchung „${entry.description}“ ist nicht ausgeglichen (${sumDebit} ≠ ${sumCredit}).`);
  // Reine Kostenstellenumlage (#3680): Ein DATEV-Satz hat nur eine KOST1. Über das Verrechnungskonto
  // bekommt jede Seite ihre eigene Kennung. Das Konto gleicht sich innerhalb der Buchung aus, auch beim Storno.
  if (new Set(lines.map((l) => l.kost1)).size > 1 && lines.every((l) => l.kost1 && l.account === lines[0]!.account && l.kost2 === lines[0]!.kost2)) {
    return lines.flatMap((l) =>
      splitEntry({ ...entry, lines: [l, { account: ACCOUNTS[kontenrahmen].verrechnung, debit: l.credit, credit: l.debit }] }, kontenrahmen),
    );
  }
  // Gleiche Beträge mit verschiedenen Kennungen müssen beim Probeexport und beim späteren Export gleich gepaart werden.
  const reihenfolge = (a: (typeof debits)[number], b: (typeof debits)[number]) =>
    b.rest - a.rest || (a.kost1 ?? "").localeCompare(b.kost1 ?? "") || (a.kost2 ?? "").localeCompare(b.kost2 ?? "");
  debits.sort(reihenfolge);
  credits.sort(reihenfolge);
  const verrechnung: Satzseite = { account: ACCOUNTS[kontenrahmen].verrechnung };
  const rows: DatevBookingRow[] = [];
  let d = 0;
  let c = 0;
  while (d < debits.length && c < credits.length) {
    const debit = debits[d]!;
    const credit = credits[c]!;
    const amount = Math.min(debit.rest, credit.rest);
    const satz = (soll: Satzseite, haben: Satzseite) => buchungssatz(entry, kontenrahmen, soll, haben, amount);
    // Zuerst als ein Satz: Zwei verschiedene Kennungen lehnt er ab, auch wenn die andere Dimension geteilt werden müsste.
    const gemeinsam = satz(debit, credit);
    rows.push(...(bekaemeFremdeKennung(kontenrahmen, entry, debit, credit) ? [satz(debit, verrechnung), satz(verrechnung, credit)] : [gemeinsam]));
    debit.rest -= amount;
    credit.rest -= amount;
    if (debit.rest === 0) d++;
    if (credit.rest === 0) c++;
  }
  return rows;
}

/** Spalten der Formatversion 13 (125, Version 9 endete mit „Land“); DATEV liest EXTF-Dateien nach Position */
export const DATEV_COLUMNS = [
  "Umsatz (ohne Soll/Haben-Kz)",
  "Soll/Haben-Kennzeichen",
  "WKZ Umsatz",
  "Kurs",
  "Basis-Umsatz",
  "WKZ Basis-Umsatz",
  "Konto",
  "Gegenkonto (ohne BU-Schlüssel)",
  "BU-Schlüssel",
  "Belegdatum",
  "Belegfeld 1",
  "Belegfeld 2",
  "Skonto",
  "Buchungstext",
  "Postensperre",
  "Diverse Adressnummer",
  "Geschäftspartnerbank",
  "Sachverhalt",
  "Zinssperre",
  "Beleglink",
  ...Array.from({ length: 8 }, (_, i) => [`Beleginfo - Art ${i + 1}`, `Beleginfo - Inhalt ${i + 1}`]).flat(),
  "KOST1 - Kostenstelle",
  "KOST2 - Kostenstelle",
  "Kost-Menge",
  "EU-Mitgliedstaat u. UStID (Bestimmung)",
  "EU-Steuersatz (Bestimmung)",
  "Abw. Versteuerungsart",
  "Sachverhalt L+L",
  "Funktionsergänzung L+L",
  "BU 49 Hauptfunktionstyp",
  "BU 49 Hauptfunktionsnummer",
  "BU 49 Funktionsergänzung",
  ...Array.from({ length: 20 }, (_, i) => [`Zusatzinformation - Art ${i + 1}`, `Zusatzinformation- Inhalt ${i + 1}`]).flat(),
  "Stück",
  "Gewicht",
  "Zahlweise",
  "Forderungsart",
  "Veranlagungsjahr",
  "Zugeordnete Fälligkeit",
  "Skontotyp",
  "Auftragsnummer",
  "Buchungstyp",
  "USt-Schlüssel (Anzahlungen)",
  "EU-Land (Anzahlungen)",
  "Sachverhalt L+L (Anzahlungen)",
  "EU-Steuersatz (Anzahlungen)",
  "Erlöskonto (Anzahlungen)",
  "Herkunft-Kz",
  "Buchungs GUID",
  "KOST-Datum",
  "SEPA-Mandatsreferenz",
  "Skontosperre",
  "Gesellschaftername",
  "Beteiligtennummer",
  "Identifikationsnummer",
  "Zeichnernummer",
  "Postensperre bis",
  "Bezeichnung SoBil-Sachverhalt",
  "Kennzeichen SoBil-Buchung",
  "Festschreibung",
  "Leistungsdatum",
  "Datum Zuord. Steuerperiode",
  "Fälligkeit",
  "Generalumkehr (GU)",
  "Steuersatz",
  "Land",
  "Abrechnungsreferenz",
  "BVV-Position",
  "EU-Mitgliedstaat u. UStID (Ursprung)",
  "EU-Steuersatz (Ursprung)",
  "Abw. Skontokonto",
] as const;

const text = (value: string) => `"${value.replace(/"/g, '""').replace(/[\r\n]+/g, " ")}"`;
const compact = (iso: string) => iso.replace(/-/g, "");
const amount = (cents: Cents) => `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
const nummern = (values: string[]) => {
  const quoted = values.map((v) => `„${v}“`);
  return `${quoted.slice(0, -1).join(", ")} und ${quoted.at(-1)}`;
};

/**
 * Belegfeld 1 ist in DATEV der Schlüssel für den Ausgleich offener Posten. Ergeben verschiedene Nummern nach dem Bereinigen
 * dasselbe Feld, nennt der Export sie (#675).
 */
function voucherWarnings(rows: DatevBookingRow[]): string[] {
  const byField = new Map<string, Set<string>>();
  for (const { voucher } of rows) {
    if (!voucher) continue;
    const field = voucherField(voucher);
    byField.set(field, (byField.get(field) ?? new Set()).add(voucher));
  }
  return [...byField]
    .filter(([, vouchers]) => vouchers.size > 1)
    .map(([field, vouchers]) => `${nummern([...vouchers].sort())} stehen im Belegfeld 1 als „${field}“; DATEV kann ihre offenen Posten verwechseln.`);
}

const germanTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** „Erzeugt am“ laut DATEV: JJJJMMTTHHMMSSFFF, in deutscher Zeit */
function stamp(date: Date): string {
  return `${germanTime.format(date).replace(/\D/g, "")}${String(date.getMilliseconds()).padStart(3, "0")}`;
}

/** Kopfzeile laut Schnittstellenbeschreibung (31 Felder) */
function headerLine(h: DatevExportHeader): string {
  const fields: (string | number)[] = [
    text("EXTF"),
    700,
    21,
    text("Buchungsstapel"),
    13,
    stamp(h.createdAt),
    "",
    text("HB"),
    text(""),
    text(""),
    h.beraterNr,
    h.mandantNr,
    compact(h.fiscalYearStart),
    4,
    compact(h.dateFrom),
    compact(h.dateTo),
    text(h.description.slice(0, 30)),
    text(""),
    1,
    0,
    1,
    text("EUR"),
    "",
    text(""),
    "",
    "",
    text(h.kontenrahmen === "SKR04" ? "04" : "03"),
    "",
    "",
    text(""),
    text(""),
  ];
  return fields.join(";");
}

/** Buchungstext im DATEV-Stapel: Das Feld fasst 60 Zeichen; gekürzt wird am Ende, der Anfang bleibt stehen (#1356) */
const BUCHUNGSTEXT_LENGTH = 60;

function bookingLine(row: DatevBookingRow): string {
  const fields: string[] = new Array(DATEV_COLUMNS.length).fill("");
  const set = (column: (typeof DATEV_COLUMNS)[number], value: string) => {
    fields[DATEV_COLUMNS.indexOf(column)] = value;
  };
  set("Umsatz (ohne Soll/Haben-Kz)", amount(row.amount));
  set("Soll/Haben-Kennzeichen", text(row.side));
  set("WKZ Umsatz", text("EUR"));
  set("Konto", row.account);
  set("Gegenkonto (ohne BU-Schlüssel)", row.contraAccount);
  set("BU-Schlüssel", row.buKey ? text(row.buKey) : "");
  set("Belegdatum", `${row.date.slice(8, 10)}${row.date.slice(5, 7)}`);
  set("Belegfeld 1", text(voucherField(row.voucher)));
  set("Buchungstext", text(row.text.slice(0, BUCHUNGSTEXT_LENGTH)));
  if (row.kost1) set("KOST1 - Kostenstelle", text(row.kost1));
  if (row.kost2) set("KOST2 - Kostenstelle", text(row.kost2));
  set("Festschreibung", row.locked ? "1" : "0");
  // DATEV-Format, Buchungsstapel, Feld 118: Kennzeichen zur bereits getauschten Buchungsrichtung (#2582, Kanzleistapel in #2602).
  if (row.generalReversal) set("Generalumkehr (GU)", text("1"));
  return fields.join(";");
}

/** Windows-1252, wie DATEV EXTF-Dateien erwartet; nicht darstellbare Zeichen werden zu „?“ */
const CP1252: Record<string, number> = {
  "€": 0x80,
  "‚": 0x82,
  ƒ: 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  ˆ: 0x88,
  "‰": 0x89,
  Š: 0x8a,
  "‹": 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  š: 0x9a,
  "›": 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};

export function encodeCp1252(value: string): Uint8Array {
  return Uint8Array.from(value, (ch) => {
    const code = ch.codePointAt(0)!;
    return CP1252[ch] ?? (code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : 0x3f);
  });
}

/** `warnings`: Nummern, die nach dem Bereinigen dasselbe Belegfeld 1 ergeben */
export function buildDatevBuchungsstapel(
  header: DatevExportHeader,
  entries: DatevExportEntry[],
): { bytes: Uint8Array; rows: DatevBookingRow[]; warnings: string[] } {
  if (!/^\d{4,7}$/.test(header.beraterNr)) throw new Error("Die Beraternummer hat 4 bis 7 Ziffern.");
  if (!/^\d{1,5}$/.test(header.mandantNr)) throw new Error("Die Mandantennummer hat 1 bis 5 Ziffern.");
  const rows = entries.flatMap((entry) => splitEntry(entry, header.kontenrahmen));
  const lines = [headerLine(header), DATEV_COLUMNS.map(text).join(";"), ...rows.map(bookingLine)];
  return { bytes: encodeCp1252(`${lines.join("\r\n")}\r\n`), rows, warnings: voucherWarnings(rows) };
}
