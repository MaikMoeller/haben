import { type XlsxFiles, xlsxZeilen } from "../xlsx.ts";

/**
 * Leser für die Tabellen im Accountable-Export.
 *
 * Gebraucht wird nur `Daten.xlsx` mit den Sheets „Ausgaben“, „Kontobewegungen“ und „Rechnungen“: dort stehen
 * Kategorie, Lieferant, Zahlungsdatum und Bankumsatz, die im DATEV-Stapel fehlen. Die echte Datei schreibt Text als
 * `t="str"` und Zahlen als Zahl; Zahlen wandelt erst der Aufrufer, der ihre Bedeutung kennt.
 */

export type { XlsxFiles } from "../xlsx.ts";

/** Eine Zeile als Objekt: Spaltenkopf der ersten Zeile → Wert der Zelle (leer, wenn nichts dasteht) */
export type XlsxRow = Record<string, string>;

/**
 * Liest ein Sheet als Liste von Zeilen, Schlüssel sind die Spaltenköpfe der ersten Zeile.
 * Gesucht wird das Sheet über seinen Namen in `xl/workbook.xml`. Fehlt es, ist das Ergebnis leer:
 * der Import läuft dann ohne die Zusatzangaben weiter, statt den Export abzulehnen.
 * `files`: die Datei, einmal mit `unzipBegrenzt` und dem Budget des Exports entpackt (entpack-grenze.ts),
 * damit mehrere Sheets sie nicht mehrfach vom Budget abziehen.
 */
export function readXlsxSheet(files: XlsxFiles, sheetName: string): XlsxRow[] {
  const rows = xlsxZeilen(files, sheetName).map((row) => row.map((cell) => cell?.text ?? ""));
  // Die erste Zeile mit Inhalt ist die Kopfzeile; sie benennt die Spalten
  const headerRow = rows.findIndex((cells) => cells.some((cell) => cell !== ""));
  const header = rows[headerRow];
  if (!header) return [];
  return rows.slice(headerRow + 1).flatMap((cells) => {
    const entry: XlsxRow = Object.fromEntries(header.flatMap((name, index) => (name ? [[name, cells[index] ?? ""]] : [])));
    return Object.values(entry).some((value) => value !== "") ? [entry] : [];
  });
}
