import type { Cents } from "@haben/core";
import { indexed, optional, optionalReference, pendingWarning, requireAmount, type Tx } from "./common.ts";
import { EntpackGrenzeError, unzipBegrenzt } from "./entpack-grenze.ts";
import { StatementParseError } from "./errors.ts";
import { minMaxDate, normalizeIban, normalizeText, parseDate, parseGermanAmount, requireDate } from "./text.ts";
import type { ParsedStatement } from "./types.ts";
import { type XlsxZelle, xlsxZeilen } from "./xlsx.ts";

/*
 * Kreditkartenumsätze der easybank als Excel-Datei (`Umsätze.xlsx`, #3864), Aufbau nach der Beispieldatei im Issue
 * (test-fixtures/easybank/README.md): ein Blatt mit Kopfblock (Feldname in Spalte A, Wert in B: Kontonummer, IBAN,
 * Kontoname, Kontotyp, Kreditrahmen, Verfügungsrahmen, Status, Stand „23 Dez 26“), darunter die Kopfzeile. Zwei Spalten
 * heißen „Buchungsdatum“: Die erste ist das Belegdatum, die zweite der Tag, an dem die Bank bucht. Haben nimmt das
 * Belegdatum als Buchungsdatum und Wertstellung; die zweite Spalte liest es nicht. Datum und Beträge stehen als Text,
 * „Betrag“ in Euro.
 *
 * Kontostand: Verfügungsrahmen − Kreditrahmen ist der Stand samt Vormerkungen. Haben übernimmt die nicht, der Endsaldo
 * zum Datum „Stand“ ist deshalb der Stand ohne ihre Summe. Ob der Export alle Vormerkungen enthält, sieht man der Datei
 * nicht an: Sie nennt ihren Datumsbereich nicht (docs/bank.md). Kartennummer und Karteninhaber liest Haben nicht.
 */

/*
 * Grenzen weit über einem echten Export: Viele Zellen können auf dieselbe geteilte Zeichenkette zeigen, und gespeicherte
 * Umsätze lassen sich nicht löschen. Entpackt genügen 4 MiB, das sind einige tausend Zeilen.
 */
const MAX_ENTPACKT = 4 * 1024 * 1024;
const MAX_ZEILEN = 5000;
const MAX_TEXT = 1000;

/** Noch nicht endgültige Umsätze; „noch nicht abgerechnet“ trägt in der zweiten Datumsspalte schon einen Tag */
const VORGEMERKT = ["vorgemerkt", "noch nicht abgerechnet"];

type Zeile = (XlsxZelle | null)[];

interface Kopf {
  felder: Map<string, XlsxZelle>;
  /** Index der Kopfzeile */
  zeile: number;
  /** Spaltenname → Positionen; „Buchungsdatum“ hat zwei */
  spalten: Map<string, number[]>;
}

const PFLICHTFELDER = ["IBAN", "Kreditrahmen", "Verfügungsrahmen", "Stand"];
const PFLICHTSPALTEN = ["Referenznummer", "Betrag", "Beschreibung", "Typ", "Status", "Originalbetrag", "Details"];

const MONATE: Record<string, number> = {
  jan: 1,
  feb: 2,
  mär: 3,
  mrz: 3,
  märz: 3,
  apr: 4,
  mai: 5,
  jun: 6,
  juni: 6,
  jul: 7,
  juli: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  okt: 10,
  nov: 11,
  dez: 12,
};

const text = (zelle: XlsxZelle | null | undefined) => zelle?.text ?? "";

/** Die Datei als Zeilen des ersten Blatts; `null`, wenn sie keine lesbare xlsx-Datei ist */
function blatt(bytes: Uint8Array): Zeile[] | null {
  try {
    return xlsxZeilen(unzipBegrenzt(bytes, { left: MAX_ENTPACKT }), null);
  } catch (error) {
    if (error instanceof EntpackGrenzeError) throw new StatementParseError(error.message);
    return null;
  }
}

/** Kopfblock und Kopfzeile der easybank; `null` bei jeder anderen Tabelle */
function kopfVon(zeilen: Zeile[]): Kopf | null {
  const zeile = zeilen.findIndex((z) => text(z[0]) === "Referenznummer");
  if (zeile < 0) return null;
  const spalten = new Map<string, number[]>();
  for (const [index, zelle] of zeilen[zeile]!.entries()) spalten.set(text(zelle), [...(spalten.get(text(zelle)) ?? []), index]);
  const felder = new Map(zeilen.slice(0, zeile).flatMap((z) => (z[1] ? [[text(z[0]), z[1]] as const] : [])));
  const vollstaendig =
    spalten.get("Buchungsdatum")?.length === 2 && PFLICHTSPALTEN.every((name) => spalten.has(name)) && PFLICHTFELDER.every((name) => felder.has(name));
  return vollstaendig ? { felder, zeile, spalten } : null;
}

export function isEasybankXlsx(bytes: Uint8Array): boolean {
  try {
    const zeilen = blatt(bytes);
    return zeilen !== null && kopfVon(zeilen) !== null;
  } catch (error) {
    if (error instanceof StatementParseError) return false;
    throw error;
  }
}

function grenzenPruefen(zeilen: Zeile[]) {
  if (zeilen.length > MAX_ZEILEN) throw new StatementParseError(`Die Datei hat mehr als ${MAX_ZEILEN} Zeilen. Exportiere einen kürzeren Zeitraum.`);
  if (zeilen.some((zeile) => zeile.some((zelle) => text(zelle).length > MAX_TEXT))) {
    throw new StatementParseError(`Die Datei enthält einen längeren Text als ${MAX_TEXT} Zeichen.`);
  }
}

/** Ein Euro-Betrag aus einer Textzelle; Zahlenzellen läse man nur über Gleitkommazahlen */
function betrag(zelle: XlsxZelle | null | undefined, where: string): Cents {
  const roh = text(zelle);
  return requireAmount(zelle && !zelle.zahl ? parseGermanAmount(roh) : null, roh, where);
}

/** „23 Dez 26“ → „2026-12-23“ */
function standDatum(wert: string): string {
  const teile = /^(\d{1,2})\.? (\p{L}+)\.? (\d{2}|\d{4})$/u.exec(normalizeText(wert));
  const monat = teile && MONATE[teile[2]!.toLowerCase()];
  const datum = monat ? parseDate(`${teile[1]}.${monat}.${teile[3]}`) : null;
  if (!datum) throw new StatementParseError(`Ungültiges Datum „${wert}“ (Feld „Stand“).`);
  return datum;
}

/** Der Originalbetrag einer Zahlung in fremder Währung („-474,41 USD“); leer bei Euro */
function fremderBetrag(wert: string): string {
  const waehrung = /[A-Z]{3}$/.exec(wert)?.[0];
  return waehrung && waehrung !== "EUR" ? `Originalbetrag ${wert}` : "";
}

/** Ein Umsatz; vorgemerkte liefern nur ihren Betrag */
function umsatz(zeile: Zeile, kopf: Kopf, where: string): { vorgemerkt: Cents } | { gebucht: Tx } {
  const zelle = (name: string, nr = 0) => zeile[kopf.spalten.get(name)![nr]!];
  const wert = (name: string, nr = 0) => text(zelle(name, nr));
  const amount = betrag(zelle("Betrag"), where);
  const status = wert("Status");
  if (VORGEMERKT.includes(status)) return { vorgemerkt: amount };
  if (status !== "abgerechnet") throw new StatementParseError(`Unbekannter Status „${status}“ (${where}).`);
  const beschreibung = normalizeText(wert("Beschreibung"));
  const zweck = normalizeText(wert("Details")) || beschreibung;
  const referenz = zelle("Referenznummer");
  const datum = requireDate(wert("Buchungsdatum"), where);
  return {
    gebucht: {
      bookingDate: datum,
      valueDate: datum,
      amount,
      currency: "EUR",
      counterpartyName: beschreibung,
      purpose: [zweck, fremderBetrag(wert("Originalbetrag"))].filter(Boolean).join(" · "),
      type: optional(wert("Typ")),
      // Lange Nummern stehen als Zahlenzelle in der Datei und haben Stellen verloren
      bankReference: referenz && !referenz.zahl ? optionalReference(referenz.text) : undefined,
    },
  };
}

export function parseEasybankXlsx(bytes: Uint8Array): ParsedStatement {
  const zeilen = blatt(bytes);
  const kopf = zeilen && kopfVon(zeilen);
  if (!zeilen || !kopf) {
    throw new StatementParseError("Diese Excel- oder ZIP-Datei kennt Haben nicht. Ein ZIP-Archiv entpackst du vorher.");
  }
  grenzenPruefen(zeilen);
  const feld = (name: string) => kopf.felder.get(name)!;
  const iban = normalizeIban(text(feld("IBAN")));
  if (!iban) throw new StatementParseError("Die Datei nennt keine gültige IBAN.");
  const stand = standDatum(text(feld("Stand")));
  const umsaetze = zeilen.flatMap((zeile, index) =>
    index > kopf.zeile && zeile.some((zelle) => text(zelle) !== "") ? [umsatz(zeile, kopf, `Zeile ${index + 1}`)] : [],
  );
  const gebucht = umsaetze.flatMap((u) => ("gebucht" in u ? [u.gebucht] : []));
  const vorgemerkt = umsaetze.flatMap((u) => ("vorgemerkt" in u ? [u.vorgemerkt] : []));
  const verfuegbar = betrag(feld("Verfügungsrahmen"), "Feld „Verfügungsrahmen“");
  const rahmen = betrag(feld("Kreditrahmen"), "Feld „Kreditrahmen“");
  return {
    format: "easybank-xlsx",
    accountIban: iban,
    accountName: optional(normalizeText(text(kopf.felder.get("Kontoname")))),
    currency: "EUR",
    periodFrom: minMaxDate(gebucht.map((t) => t.bookingDate)).from,
    periodTo: stand,
    closingBalance: verfuegbar - rahmen - vorgemerkt.reduce((summe, wert) => summe + wert, 0),
    transactions: indexed(gebucht),
    warnings: pendingWarning(vorgemerkt.length),
  };
}
