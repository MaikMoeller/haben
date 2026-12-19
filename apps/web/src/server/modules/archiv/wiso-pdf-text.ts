import { alignTableRows, type TableRow } from "@speicherstadt/pdf";
import { tabellenText, zelltext } from "../../pdf-tabellen.ts";

/** Nur die Kontaktliste hat einen gemeinsamen Tabellenkopf für alle Textblöcke der Seite. */
function kontaktspalten(zeilen: TableRow[]) {
  const kopf = zeilen.findIndex(({ cells }) => cells.length === 6 && zelltext(cells[0]!) === "Name, Anschrift" && zelltext(cells[1]!) === "Telefon");
  if (kopf < 0) return zeilen;
  return [...zeilen.slice(0, kopf), ...alignTableRows(zeilen.slice(kopf), zeilen[kopf]!, { matchByOverlap: true })];
}

/** Der Kontaktimport erkennt die Spalten an den Zeichenpositionen der Überschriften.
 * Die breiteste Zelle bestimmt den Platz je Spalte, auch wenn in einer Zeile Werte fehlen. */
export async function wisoPageTexts(pdf: Uint8Array, maxPages: number) {
  const result = await tabellenText(pdf, maxPages, (zeilen) => {
    const rows = kontaktspalten(zeilen).map(({ cells }) => cells.map((cell) => ({ column: cell.column, text: zelltext(cell) })));
    const breiten: number[] = [];
    for (const row of rows) {
      for (const { column, text } of row) breiten[column] = Math.max(breiten[column] ?? 0, text.length);
    }
    const positionen = [0];
    for (const breite of breiten) positionen.push(positionen.at(-1)! + breite + 2);
    return rows
      .map((row) =>
        row.reduce((line, { column, text }) => {
          const start = positionen[column]!;
          // Keine riesigen Leerläufe erzeugen oder Spalten beim Kürzen zusammenlegen.
          if (start > 4096) throw new Error("WISO-Tabelle zu breit");
          return line.padEnd(start) + text;
        }, ""),
      )
      .join("\n");
  });
  // Unvollständige Zeilen können Beträge oder Teile einer Anschrift verlieren.
  return result && !result.cut ? { pages: result.pages, truncated: result.truncated } : null;
}
