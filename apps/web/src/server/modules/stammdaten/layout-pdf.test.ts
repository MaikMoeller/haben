import { fehlendeAngaben, type LayoutBeispiel } from "@haben/dokumente";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { layoutSeiten } from "./layout-pdf.ts";

vi.mock("../../env.ts", () => ({ env: () => ({}) }));
afterAll(schliessePdfLeser);
afterEach(() => {
  vi.restoreAllMocks();
});

const setzen = (mainFileContent: string) => NodeCompiler.create().pdf({ mainFileContent });

it("liest eine umgebrochene Anschrift in der linken Spalte und erkennt den fehlenden Ort", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["10969 Berlin"] } };
  const spalten = (ort: string) => setzen(`#grid(columns: (60mm, 60mm), [10969], [Firma], [${ort}], [Mahnung])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(spalten("Berlin")))).toEqual([]);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(spalten("")))).toEqual(["Anschrift des Empfängers („10969 Berlin“)"]);
});

it("liest eine zentrierte Anschrift trotz unterschiedlicher Zeilenanfänge spaltenweise", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const pdf = setzen(`#grid(columns: (60mm, 60mm), [#align(center)[20457]], [Firma], [#align(center)[Hamburg]], [Mahnung])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual([]);
});

it.each([8, 15])("liest einen umgebrochenen Empfängernamen über einer Tabelle mit %i mm breiter Nummernspalte", async (breite) => {
  const info = vi.spyOn(pdfLeser().leser, "info");
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["Mustermann Beratungs GmbH"] } };
  const pdf = setzen(`#grid(columns: (60mm, 60mm), [Mustermann], [Firma], [Beratungs GmbH], [Mahnung])

#grid(columns: (${breite}mm, 60mm), [Nr.], [Offene Rechnung], [1], [Rechnung RE-2026-001])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual([]);
  expect(info).not.toHaveBeenCalled();
});

it("ergänzt einen fehlenden Teil des Empfängernamens nicht aus einer anderen Tabelle", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["Mustermann Beratungs GmbH"] } };
  const pdf = setzen(`#grid(columns: (60mm, 60mm), [An], [Firma], [Mustermann], [Mahnung])

#grid(columns: (60mm, 60mm), [Beratungs GmbH], [Rechnung], [Betrag], [120,00])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual(["Anschrift des Empfängers („Mustermann Beratungs GmbH“)"]);
});

it("ordnet schräge Vermerke ihrer Seite zu und unterscheidet sie vom Wort Entwurf im Fließtext", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Entwurf", data: { author: "Firma", recipient: [], draft: "ENTWURF" } };
  const pdf = setzen(`Firma
#place(center + horizon, rotate(-45deg, text(48pt)[ENTWURF]))
#pagebreak()
Entwurf einer Zeichnung
#pagebreak()
ENTWURF`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual(["Vermerk „ENTWURF“ auf Seite 2"]);
});

it("wertet schrägen Fließtext in gemischter Schreibweise nicht als Entwurfsvermerk", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Entwurf", data: { author: "Firma", recipient: [], draft: "ENTWURF" } };
  const pdf = setzen(`Firma
#place(center + horizon, rotate(-45deg, text(18pt)[Entwurf einer Zeichnung]))`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual(["Vermerk „ENTWURF“ auf Seite 1"]);
});

it.each([15, 45])("erkennt den um %i Grad geneigten Absender", async (winkel) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Absender", data: { author: "Musterfirma", recipient: [] } };
  const pdf = setzen(`Mahnung
#place(center + horizon, rotate(-${winkel}deg, text(18pt)[Musterfirma]))`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual([]);
});

it("bricht bei einer gekürzten Textebene die Prüfung ab", async () => {
  vi.spyOn(pdfLeser().leser, "pageText").mockResolvedValueOnce({ width: 595, height: 842, lines: [], diagonalLines: [], truncated: true });
  await expect(layoutSeiten(setzen("Probe"))).rejects.toThrow("Unvollständige Textebene");
});

it("bricht ab, wenn der Worker die angeforderten schrägen Zeilen nicht liefert", async () => {
  vi.spyOn(pdfLeser().leser, "pageText").mockResolvedValueOnce({ width: 595, height: 842, lines: [], truncated: false });
  await expect(layoutSeiten(setzen("Probe"))).rejects.toThrow("Unvollständige Textebene");
});

it.each([
  { fall: "dem Tabellenkopf", kopf: "[Pos], [Rechnung], [Offen], ", schrift: "11pt" },
  { fall: "einem kleiner gesetzten Tabellenkopf", kopf: "[Pos], [Rechnung], [Offen], ", schrift: "9pt" },
  { fall: "einer kleiner gesetzten Position", kopf: "", schrift: "9pt" },
])("liest den Ort direkt über $fall und erkennt einen fehlenden Ort", async ({ kopf, schrift }) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const mahnung = (ort: string) =>
    setzen(`#set par(spacing: 0pt)
#grid(columns: (60mm, 60mm), [Beispiel GmbH], [Firma], [Hafenweg 3], [Mahnung], [20457], [Datum: 02.10.2026], [${ort}], [])

#set text(size: ${schrift})
#grid(columns: (10mm, 60mm, 25mm), ${kopf}[1], [Rechnung RE-2026-001], [120,00])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(mahnung("Hamburg")))).toEqual([]);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(mahnung("")))).toEqual(["Anschrift des Empfängers („20457 Hamburg“)"]);
});

it.each([
  { fall: "einer Position", abstand: "", zweite: "" },
  { fall: "einer Position ohne Absatzabstand", abstand: "#set par(spacing: 0pt)", zweite: "" },
  { fall: "zwei Positionen mit engem Abstand", abstand: "#set par(spacing: 0.3em)", zweite: ", [2], [Rechnung RE-2026-002], [40,00]" },
])("liest den Ort in der letzten Adresszeile über $fall", async ({ abstand, zweite }) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const pdf = setzen(`${abstand}
#grid(columns: (60mm, 60mm), [Beispiel GmbH], [Firma], [Hafenweg 3], [Mahnung], [20457], [Datum: 02.10.2026], [Hamburg], [])

#grid(columns: (8mm, 60mm, 25mm), [1], [Rechnung RE-2026-001], [120,00]${zweite})`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual([]);
});

// Die Anschrift endet mit der Postleitzahl, der Ort fehlt. Darunter steht als eigener Absatz eine Zeile mit Ort und
// Datum des Absenders. pdftotext meldete den fehlenden Ort in allen Fällen.
it.each([
  { fall: "einer Tabelle mit Kopf", abstand: "", tabelle: "[Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00]" },
  { fall: "einer Tabelle ohne Kopf mit zwei Positionen", abstand: "", tabelle: "[1], [Rechnung RE-2026-001], [120,00], [2], [Rechnung RE-2026-002], [40,00]" },
  { fall: "einer einzelnen Position", abstand: "", tabelle: "[1], [Rechnung RE-2026-001], [120,00]" },
  {
    fall: "zwei Positionen mit Kopf, mehr Abstand darüber",
    abstand: "#v(2mm)",
    tabelle: "[Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00], [2], [Rechnung RE-2026-002], [40,00]",
  },
  {
    fall: "zwei Positionen ohne Kopf, mehr Abstand darüber",
    abstand: "#v(2mm)",
    tabelle: "[1], [Rechnung RE-2026-001], [120,00], [2], [Rechnung RE-2026-002], [40,00]",
  },
])("ergänzt den fehlenden Ort nicht aus einer Zeile mit Ort und Datum über $fall", async ({ abstand, tabelle }) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const pdf = setzen(`#grid(columns: (60mm, 60mm), [Beispiel GmbH], [Firma], [Hafenweg 3], [Mahnung], [20457], [Datum: 02.10.2026])
${abstand}
Hamburg, den 02.10.2026

#grid(columns: (10mm, 60mm, 25mm), ${tabelle})`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual(["Anschrift des Empfängers („20457 Hamburg“)"]);
});

it("ergänzt den fehlenden Ort nicht aus der Zeile mit Ort und Datum unter einer Anschrift aus einzeiligen Absätzen", async () => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const layout = (ort: string) => `#grid(columns: (60mm, 60mm), [Beispiel GmbH

Hafenweg 3

20457${ort ? `\\ ${ort}` : ""}], [Firma\\ Mahnung\\ Kundennr. 4711])
Hamburg, den 02.10.2026

#grid(columns: (10mm, 60mm, 25mm), [Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00])`;
  expect(fehlendeAngaben(beispiel, await layoutSeiten(setzen(layout("Hamburg"))))).toEqual([]);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(setzen(layout(""))))).toEqual(["Anschrift des Empfängers („20457 Hamburg“)"]);
});

// Alle Zeilen der Anschrift im selben, etwas weiteren Abstand (row-gutter 0.8em): kein Absatz, also keine Trennung
it.each([
  { fall: "Name über zwei Zeilen", recipient: ["Mustermann Beratungs GmbH"] },
  { fall: "Postleitzahl und Ort in zwei Zeilen", recipient: ["20457 Hamburg"] },
])("liest eine gleichmäßig gesetzte Anschrift mit weiterem Zeilenabstand spaltenweise: $fall", async ({ recipient }) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient } };
  const pdf =
    setzen(`#grid(columns: (60mm, 60mm), row-gutter: 0.8em, [Mustermann], [Firma], [Beratungs GmbH], [Mahnung], [Hafenweg 3], [Datum: 02.10.2026], [20457], [Kundennr. 4711], [Hamburg], [])

#grid(columns: (10mm, 60mm, 25mm), [Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00])`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual([]);
});

it.each([9, 10])("trennt die zentrierte Anschrift vom Tabellenkopf in %i Punkt", async (schrift) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const mahnung = (ort: string, tabelle: string) =>
    setzen(`#set par(spacing: 0pt)
#grid(columns: (60mm, 60mm), [Beispiel GmbH], [Firma], [Hafenweg 3], [Mahnung],
  [#align(center)[20457]], [Datum: 02.10.2026], [#align(center)[${ort}]], [])

#set text(size: ${schrift}pt)
${tabelle}`);

  const rechnungen = "#grid(columns: (10mm, 60mm, 25mm), [Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00])";
  // Die Überschrift „Hamburg“ beginnt direkt unter der Postleitzahl.
  const nachOrt = "#grid(columns: (25.5mm, 44.5mm, 25mm), [Pos], [Hamburg], [Offen], [1], [Rechnung RE-2026-001], [120,00])";
  expect(fehlendeAngaben(beispiel, await layoutSeiten(mahnung("Hamburg", rechnungen)))).toEqual([]);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(mahnung("", nachOrt)))).toEqual(["Anschrift des Empfängers („20457 Hamburg“)"]);
});

it.each([
  {
    fall: "mit Ort",
    ende: "[Datum], [], [], [#align(center)[Hamburg]], [02.10.2026], [], []",
    tabelle: "#grid(columns: (9mm, 60mm, 25mm), [Pos], [Rechnung], [Offen], [1], [Rechnung RE-2026-001], [120,00])",
    fehlt: [],
  },
  {
    fall: "mit Ort nur im Tabellenkopf",
    ende: "[02.10.2026], [], []",
    tabelle: "#grid(columns: (25.5mm, 44.5mm, 25mm), [Pos], [Hamburg], [Offen], [1], [RE-2026-001], [120,00])",
    fehlt: ["Anschrift des Empfängers („20457 Hamburg“)"],
  },
])("trennt eine dreispaltige Tabelle vom vierspaltigen Briefkopf ($fall)", async ({ ende, tabelle, fehlt }) => {
  const beispiel: LayoutBeispiel = { art: "mahnung", name: "Spalten", data: { author: "Firma", recipient: ["20457 Hamburg"] } };
  const pdf = setzen(`#set par(spacing: 0pt)
#grid(columns: (60mm, 30mm, 20mm, 20mm),
  [#align(center)[Beispiel GmbH]], [Firma], [Seite], [1/1],
  [#align(center)[Hafenweg 3]], [Mahnung], [], [],
  [#align(center)[20457]], ${ende})

${tabelle}`);
  expect(fehlendeAngaben(beispiel, await layoutSeiten(pdf))).toEqual(fehlt);
});
