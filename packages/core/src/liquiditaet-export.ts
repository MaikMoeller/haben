import { HORIZONTE, SICHERHEITEN, type Horizont, type LiquiditaetsPosten, type Raster, type VorschauKennzahl } from "./liquiditaet.ts";
import { toCsv, type Cents } from "./money.ts";
import { datumDeutsch } from "./period.ts";

/*
 * Export der Liquiditätsvorschau und des Rückblicks als CSV (#2539): genau die Ansicht der Seite, dazu ein Kopf mit Firma,
 * Horizont bzw. Aufnahme, Stand, Annahmen und Szenario. Die Texte für Kopf und Tabellen stehen hier einmal, für CSV, PDF und Seite;
 * die Daten stellt das Server-Modul `liquiditaet/export.ts` zusammen. Beträge in ganzen Cent, Ausgänge negativ wie auf der
 * Seite; Datumsspalten im CSV-Format der Exporte (JJJJ-MM-TT), Kopfdaten deutsch wie bei der BWA.
 */

export interface LiquiditaetExportPosten {
  /** Tag im CSV-Format (JJJJ-MM-TT) */
  datum: string;
  text: string;
  quelle: string;
  sicherheit: string;
  /** Eingang positiv, Ausgang negativ */
  betrag: Cents;
}

export interface LiquiditaetExportZeitraum {
  text: string;
  anfang: Cents;
  eingaenge: Cents;
  /** Negativ wie auf der Seite */
  ausgaenge: Cents;
  ende: Cents;
  /** Stand am Ende ohne Szenario, auch wenn er gleich ist; null nur, wenn kein Szenario läuft */
  endeOhneSzenario: Cents | null;
  tiefpunkt: Cents;
  tiefpunktDatum: string;
}

export interface LiquiditaetExport {
  firma: string;
  /** Tag, an dem die Zahlen gelten */
  stand: string;
  horizont: Horizont;
  /** Letzter Tag des Horizonts */
  bis: string;
  /** Die Schalter der Seite, mit denen gerechnet ist: Ohne sie ließen sich zwei Dateien mit verschiedenen Zahlen nicht unterscheiden */
  annahmen: { ueberfaellige: boolean; skonto: boolean; zahlungsverhalten: boolean };
  /** Der Satz des Szenarios ohne das Wort „Szenario“ vorn; null ohne */
  szenarioText: string | null;
  kennzahlen: VorschauKennzahl[];
  raster: Raster;
  zeitraeume: LiquiditaetExportZeitraum[];
  gesamt: Omit<LiquiditaetExportZeitraum, "text">;
  posten: LiquiditaetExportPosten[];
  hinweise: string[];
}

/** Die Sicherheit eines Postens als Text der Seite: die Stufe, dazu privat und überfällig mit dem eigentlichen Termin */
export function postenSicherheitText(p: LiquiditaetsPosten): string {
  const teile: string[] = [SICHERHEITEN[p.sicherheit]];
  if (p.privat) teile.push("privat");
  if (p.ueberfaellig) teile.push(`überfällig (fällig ${datumDeutsch(p.faellig ?? p.datum)})`);
  return teile.join(", ");
}

/** Die Schalter als Text, jeder in beiden Stellungen genannt */
function annahmenText({ ueberfaellige, skonto, zahlungsverhalten }: LiquiditaetExport["annahmen"]): string {
  return [
    ueberfaellige ? "überfällige Forderungen eingerechnet" : "ohne überfällige Forderungen",
    skonto ? "Verbindlichkeiten zum Skonto-Termin" : "Verbindlichkeiten zur Fälligkeit",
    zahlungsverhalten ? "Zahlungsverhalten eingerechnet" : "ohne Zahlungsverhalten",
  ].join("; ");
}

/** Kopf der Datei: je Angabe Bezeichnung und Wert */
export function liquiditaetKopf(e: LiquiditaetExport): { label: string; wert: string }[] {
  return [
    { label: "Firma", wert: e.firma || "–" },
    { label: "Horizont", wert: `${HORIZONTE[e.horizont].label} (${datumDeutsch(e.stand)}–${datumDeutsch(e.bis)})` },
    { label: "Stand", wert: `${datumDeutsch(e.stand)}, vorläufig: neue Posten und Buchungen ändern die Vorschau` },
    { label: "Annahmen", wert: annahmenText(e.annahmen) },
    { label: "Szenario", wert: e.szenarioText ?? "keins" },
  ];
}

/**
 * Die Vorschau als eine CSV-Datei (CSV-Format der Exporte: Semikolon, Dezimalkomma, UTF-8 mit BOM): oben der Kopf, dann die
 * Kennzahlen, die Tabelle je Woche oder Monat mit der Gesamt-Zeile, alle Posten und am Ende die Hinweise. Mit einem Szenario
 * stehen seine Werte in eigenen Spalten; die Summen sind die der gezeigten Ansicht der Seite.
 */
export function liquiditaetToCsv(e: LiquiditaetExport): string {
  const mitSzenario = e.szenarioText !== null;
  const rows: (string | Cents)[][] = [[`Liquiditätsvorschau ${HORIZONTE[e.horizont].label}`, e.firma]];
  for (const k of liquiditaetKopf(e)) rows.push([k.label, k.wert]);
  rows.push([], ["Kennzahl", "Euro", "Anmerkung", ...(mitSzenario ? ["Im Szenario (Euro)", "Anmerkung im Szenario"] : [])]);
  for (const k of e.kennzahlen) rows.push([k.label, k.wert, k.detail, ...(mitSzenario ? [k.szenario?.wert ?? "", k.szenario?.detail ?? ""] : [])]);
  rows.push(
    [],
    [
      e.raster === "woche" ? "Woche" : "Monat",
      "Anfang (EUR)",
      "Eingänge (EUR)",
      "Ausgänge (EUR)",
      "Ende (EUR)",
      "Tiefster Stand (EUR)",
      "Tiefster Stand am",
      ...(mitSzenario ? ["Ende ohne Szenario (EUR)"] : []),
    ],
  );
  const zeile = (z: LiquiditaetExportZeitraum): (string | Cents)[] => [
    z.text,
    z.anfang,
    z.eingaenge,
    z.ausgaenge,
    z.ende,
    z.tiefpunkt,
    z.tiefpunktDatum,
    ...(mitSzenario ? [z.endeOhneSzenario ?? ""] : []),
  ];
  for (const z of e.zeitraeume) rows.push(zeile(z));
  rows.push(zeile({ text: "Gesamt", ...e.gesamt }));
  rows.push([], ["Datum", "Posten", "Quelle", "Sicherheit", "Betrag (EUR)"]);
  for (const p of e.posten) rows.push([p.datum, p.text, p.quelle, p.sicherheit, p.betrag]);
  rows.push([], ["Hinweise"]);
  for (const h of e.hinweise) rows.push(["Hinweis", h]);
  return toCsv(rows);
}

export interface RueckblickExportZeitraum {
  text: string;
  /** „Stand 29.12.“, wenn der Stichtag vor dem Ende des Zeitraums liegt; null sonst */
  stichtagText: string | null;
  erwartet: Cents;
  /** null: noch nicht bekannt */
  tatsaechlich: Cents | null;
  abweichung: Cents | null;
}

export interface RueckblickExport {
  firma: string;
  stand: string;
  /** Tag der gewählten Aufnahme; null: noch keine */
  aufnahme: string | null;
  /** Namen der Konten der Aufnahme */
  konten: string[];
  raster: Raster;
  /** Letzter Tag der Aufnahme; null ohne */
  bis: string | null;
  /** Leerer Zustand der Seite; null, wenn es eine Aufnahme gibt */
  leer: { titel: string; absaetze: readonly string[] } | null;
  kennzahlen: { label: string; wert: Cents; detail: string }[] | null;
  gruende: {
    bis: string;
    text: string;
    fussnote: string;
    zeilen: { label: string; erwartet: Cents; tatsaechlich: Cents | null; abweichung: Cents | null; hint?: string }[];
    abweichung: Cents;
  } | null;
  zeitraeume: RueckblickExportZeitraum[];
  hinweise: string[];
}

/** Kopf der Datei: Firma, Aufnahme, Konten, gewähltes Raster und Stand */
export function rueckblickKopf(e: RueckblickExport): { label: string; wert: string }[] {
  return [
    { label: "Firma", wert: e.firma || "–" },
    { label: "Aufnahme", wert: e.aufnahme ? datumDeutsch(e.aufnahme) : "noch keine Aufnahme" },
    { label: "Konten", wert: e.konten.length > 0 ? new Intl.ListFormat("de").format(e.konten) : "–" },
    { label: "Vergleich je", wert: e.raster === "monat" ? "Monat" : "Woche" },
    { label: "Stand", wert: datumDeutsch(e.stand) },
  ];
}

/**
 * Der Rückblick als eine CSV-Datei: Kopf, dann die Kennzahlen, „Woher die Abweichung kommt“ je Gruppe, der Vergleich je
 * Woche oder Monat und am Ende die Hinweise. Was noch nicht bekannt ist, steht wie auf der Seite als Text in der Zelle.
 * Ohne Aufnahme nennt die Datei den leeren Zustand der Seite.
 */
export function rueckblickToCsv(e: RueckblickExport): string {
  const rows: (string | Cents)[][] = [[e.aufnahme ? `Rückblick ${datumDeutsch(e.aufnahme)}` : "Rückblick", e.firma]];
  for (const k of rueckblickKopf(e)) rows.push([k.label, k.wert]);
  if (e.leer) {
    rows.push([], [e.leer.titel]);
    for (const absatz of e.leer.absaetze) rows.push([absatz]);
  } else {
    if (e.kennzahlen) {
      rows.push([], ["Kennzahl", "Euro", "Anmerkung"]);
      for (const k of e.kennzahlen) rows.push([k.label, k.wert, k.detail]);
    }
    if (e.gruende) {
      const g = e.gruende;
      rows.push([], [`Woher die Abweichung bis ${datumDeutsch(g.bis)} kommt`], [g.text], [g.fussnote], []);
      rows.push(["Gruppe", "Vorhergesagt (EUR)", "Tatsächlich (EUR)", "Abweichung (EUR)", "Anmerkung"]);
      for (const z of g.zeilen) rows.push([z.label, z.erwartet, z.tatsaechlich ?? "noch nicht bekannt", z.abweichung ?? "–", z.hint ?? ""]);
      rows.push([`Abweichung am ${datumDeutsch(g.bis)}`, "", "", g.abweichung, ""]);
    }
    rows.push([], [e.raster === "monat" ? "Vergleich je Monat" : "Vergleich je Woche"]);
    rows.push([`Kontostand am letzten Tag des Zeitraums, vorhergesagt am ${datumDeutsch(e.aufnahme!)}.`], []);
    rows.push([e.raster === "monat" ? "Monat" : "Woche", "Vorhergesagt (EUR)", "Tatsächlich (EUR)", "Abweichung (EUR)"]);
    for (const z of e.zeitraeume)
      rows.push([z.stichtagText ? `${z.text} (${z.stichtagText})` : z.text, z.erwartet, z.tatsaechlich ?? "noch nicht bekannt", z.abweichung ?? "–"]);
  }
  rows.push([], ["Hinweise"]);
  for (const h of e.hinweise) rows.push(["Hinweis", h]);
  return toCsv(rows);
}
