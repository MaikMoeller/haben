import { detectOwnInvoice } from "@haben/core";
import { renderInvoicePdf } from "@haben/dokumente";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ownCompanyOf } from "./own-invoice-facts.ts";
import { invoiceDocument, ownSeller } from "./own-invoice-fixtures.ts";
import { pdfDienst, schliesseBelegseiten } from "./pdf-dienst.ts";
import { pdfTextLines } from "./pdf-text.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

vi.mock("../../env.ts", () => ({ env: () => ({}) }));
afterAll(schliesseBelegseiten);
afterEach(() => {
  vi.restoreAllMocks();
});

const company = ownCompanyOf({ ...ownSeller, bundesland: "BW" });

describe("PDF-Zeilen für die Erkennung eigener Rechnungen", () => {
  it("trennt Anschrift und Infoblock und verortet die Fußzeile relativ zur Seite", async () => {
    const pdf = textPdf([[`${"\n".repeat(6)}Müller & Söhne`, `${"\n".repeat(6)}Rechnung 42${"\n".repeat(40)}USt-IdNr. DE123`]], 500);
    const lines = await pdfTextLines(pdf);
    expect(lines).toEqual([
      { page: 1, text: "Müller & Söhne", left: 0.1, top: expect.closeTo(0.16, 2) },
      { page: 1, text: "Rechnung 42", left: 0.6, top: expect.closeTo(0.16, 2) },
      { page: 1, text: "USt-IdNr. DE123", left: 0.6, top: expect.closeTo(0.825, 2) },
    ]);
  });

  it("zählt leere Seiten mit und liest höchstens fünf Seiten", async () => {
    const info = vi.spyOn(pdfDienst().leser, "info");
    const read = vi.spyOn(pdfDienst().leser, "pageText");
    const lines = await pdfTextLines(textPdf(["", "", "", "", "Fünf", "Sechs"]));
    expect(lines).toEqual([expect.objectContaining({ page: 5, text: "Fünf" })]);
    expect(read.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3, 4, 5]);
    expect(info).not.toHaveBeenCalled();
  });

  it("bricht die Erkennung einer eigenen Rechnung auch während der ersten Textabfrage ab", async () => {
    const { leser } = pdfDienst();
    const zeitlimit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(zeitlimit.signal);
    const lesen = leser.pageText.bind(leser);
    vi.spyOn(leser, "pageText").mockImplementationOnce((...args) => {
      const lauf = lesen(...args);
      zeitlimit.abort();
      return lauf;
    });
    expect(await pdfTextLines(textPdf(["Rechnung RE-2026-001"]))).toBeNull();
  });

  it("verwirft auch frühere Zeilen, wenn eine Seite die Wortgrenze überschreitet", async () => {
    const { leser } = pdfDienst();
    const read = leser.pageText.bind(leser);
    vi.spyOn(leser, "pageText").mockImplementation(async (source, page) => ({
      ...(await read(source, page)),
      truncated: page === 2,
    }));
    expect(await pdfTextLines(textPdf(["Unsere USt-IdNr. DE123", "Empfänger"]))).toBeNull();
  });

  it("begrenzt die UTF-8-Bytes aller Seiten zusammen auf 20 MiB", async () => {
    const text = "Ü".repeat(4 * 1024 * 1024); // 8 MiB je Seite
    vi.spyOn(pdfDienst().leser, "pageText").mockResolvedValue({
      width: 595,
      height: 842,
      lines: [{ rotation: 0, words: [{ text, x: 50, y: 60, width: 200, height: 12 }] }],
      truncated: false,
    });
    expect((await pdfTextLines(textPdf(["A", "B"])))?.length).toBe(2);
    expect(await pdfTextLines(textPdf(["A", "B", "C"]))).toBeNull();
  });

  it("liefert für einen Scan oder eine beschädigte Datei keine Zeilen", async () => {
    expect(await pdfTextLines(scanPdf())).toBeNull();
    expect(await pdfTextLines(new TextEncoder().encode("%PDF-1.7 kaputt"))).toBeNull();
  });
});

describe("eigene Rechnung an der Textebene erkennen", () => {
  it("die eigene Rechnung im Layout von Haben: sicher", async () => {
    const lines = await pdfTextLines(renderInvoicePdf(invoiceDocument("eigene")));
    expect(lines).not.toBeNull();
    const verdict = detectOwnInvoice({ lines: lines! }, company);
    expect(verdict.level).toBe("sicher");
    expect(verdict.signals.filter((s) => s.direction === "own").map((s) => s.rule)).toEqual(
      expect.arrayContaining(["ust-id-im-text", "steuernummer-im-text", "iban-im-text"]),
    );
  });

  /**
   * Bezugszeichenzeile nach DIN 5008: Beschriftungen in einer Zeile, die Werte darunter. Typst schreibt das Raster
   * zeilenweise ins PDF, wie die meisten Programme; die Regeln lesen die Beschriftung aus der Zeile vor dem Wert.
   */
  function bezugszeichen(beschriftung: string, absender: string, empfaenger: string, fuss: string): Uint8Array {
    return new Uint8Array(
      NodeCompiler.create().pdf({
        mainFileContent: `#set page(paper: "a4", margin: (x: 25mm, top: 20mm, bottom: 20mm))
#set text(size: 10pt)
#place(top + left)[${absender}]
#place(top + left, dy: 30mm)[${empfaenger}]
#place(top + left, dy: 90mm, grid(columns: (40mm, 40mm, 45mm, 35mm), row-gutter: 2mm, [Kundennummer], [Rechnungsnummer], [${beschriftung}], [Datum], [10042], [RE-2026-042], [${ownSeller.ustId}], [01.10.2026]))
#place(top + left, dy: 120mm)[Rechnung RE-2026-042 \\ Gestaltung Flyer 500,00 EUR \\ Umsatzsteuer 19 % 95,00 EUR \\ Gesamt 595,00 EUR]
#place(bottom + left)[${fuss}]`,
      }),
    );
  }

  it("liest die Beschriftung über dem Wert in einer Bezugszeichenzeile: eigene Rechnung sicher", async () => {
    const pdf = bezugszeichen(
      "Unsere USt-IdNr.",
      "Musterdesign Weber · Königstraße 1 · 70173 Stuttgart",
      "Kunde AG \\ Hauptstraße 5 \\ 10115 Berlin",
      "Musterdesign Weber · Commerzbank",
    );
    const verdict = detectOwnInvoice({ lines: (await pdfTextLines(pdf))! }, company);
    expect(verdict.level).toBe("sicher");
    expect(verdict.signals).toContainEqual(expect.objectContaining({ rule: "ust-id-im-text", direction: "own", confidence: 0.85 }));
  });

  it("liest die Beschriftung über dem Wert in einer Bezugszeichenzeile: „Ihre USt-IdNr.“ gehört dem Empfänger", async () => {
    const pdf = bezugszeichen(
      "Ihre USt-IdNr.",
      "Druckerei Schulze GmbH · Hafenweg 3 · 20457 Hamburg",
      "Musterdesign Weber \\ Königstraße 1 \\ 70173 Stuttgart",
      "Druckerei Schulze GmbH · Hafenweg 3 · 20457 Hamburg",
    );
    const verdict = detectOwnInvoice({ lines: (await pdfTextLines(pdf))! }, company);
    expect(verdict.signals).toContainEqual(expect.objectContaining({ rule: "ust-id-im-text", direction: "foreign", confidence: 0.85 }));
  });

  it("die Rechnung eines Lieferanten an uns: keine eigene", async () => {
    const lines = await pdfTextLines(renderInvoicePdf(invoiceDocument("eingang")));
    const verdict = detectOwnInvoice({ lines: lines! }, company);
    expect(verdict.level).toBe("keine");
    expect(verdict.signals).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "name-im-text", direction: "foreign" })]));
  });
});
