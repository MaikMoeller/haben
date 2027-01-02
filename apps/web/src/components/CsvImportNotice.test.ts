import { expect, it } from "vitest";
import { csvImportNotice } from "./CsvImportNotice.ts";

const fahrten = { singular: "Fahrt", plural: "Fahrten" };

it.each([
  [{ created: 1, duplicates: 0, failed: 0 }, "1 Fahrt übernommen."],
  [{ created: 2, duplicates: 1, failed: 0, skipped: 0 }, "2 Fahrten übernommen, 1 Dublette übersprungen."],
  [{ created: 2, duplicates: 0, failed: 1, skipped: 2 }, "2 Fahrten übernommen, 2 Zeilen ohne Eintrag und 1 fehlerhafte Zeile übersprungen."],
  [{ created: 3, duplicates: 2, failed: 2, skipped: 1 }, "3 Fahrten übernommen, 2 Dubletten, 1 Zeile ohne Eintrag und 2 fehlerhafte Zeilen übersprungen."],
])("nennt Übernommenes und alles Übersprungene: %o", (result, text) => {
  expect(csvImportNotice(result, fahrten)).toBe(text);
});
