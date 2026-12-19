import { PdfError } from "@speicherstadt/pdf";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MAX_TEXT_CHARS } from "../../../lib/belegauslesung.ts";
import { pdfPageTexts, textForModel } from "./pdf-seitentext.ts";
import { pdfDienst, schliesseBelegseiten } from "./pdf-dienst.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

vi.mock("../../env.ts", () => ({ env: () => ({}) }));
afterAll(schliesseBelegseiten);
afterEach(() => {
  vi.restoreAllMocks();
});

const RECHNUNG = "Netzwerk Hosting GmbH\nRechnung RE-2026/0815 vom 15.09.2026\nWebhosting Business 12 Monate 154,32 EUR\nUmsatzsteuer 19 % 29,32 EUR";

describe("Text der Seiten für das Modell (#329)", () => {
  it("nimmt nur Seiten mit brauchbarem Text; ein Stempel oder Wasserzeichen reicht nicht", () => {
    const result = textForModel([RECHNUNG, "KOPIE", "   \n  ", "Seite 4: Allgemeine Geschäftsbedingungen der Netzwerk Hosting GmbH, Stand 2026"]);
    expect(result.missingPages).toEqual([2, 3]);
    expect(result.cut).toBe(false);
    expect(result.text).toContain("--- Seite 1 ---\nNetzwerk Hosting GmbH");
    expect(result.text).toContain("--- Seite 4 ---");
    expect(result.text).not.toContain("KOPIE");
  });

  it("ohne brauchbaren Text: kein Text", () => {
    expect(textForModel(["", "  "])).toEqual({ text: null, missingPages: [1, 2], cut: false });
  });

  it("kürzt sehr langen Text und sagt es", () => {
    const result = textForModel([`${RECHNUNG}\n${"Position 1 Hosting 10,00 EUR\n".repeat(5000)}`]);
    expect(result.cut).toBe(true);
    expect(result.text!.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(result.text).toMatch(/\[… gekürzt\]$/);
  });

  it("liest nach Erreichen der Textgrenze keine weiteren Seiten für das Modell (#3366)", async () => {
    const seite = "Rechnung der Musterwerke, laufende Leistungen 1234 EUR\n".repeat(48);
    const pdf = textPdf(Array.from({ length: 20 }, () => seite));
    const lesen = vi.spyOn(pdfDienst().leser, "pageText");
    const gelesen = await pdfPageTexts(pdf);
    expect(gelesen?.truncated).toBe(true);
    expect(lesen.mock.calls.length).toBeLessThan(20);
    expect(lesen).toHaveBeenCalledTimes(gelesen!.pages.length);
    expect(textForModel(gelesen!.pages).cut).toBe(true);
    expect(textForModel(gelesen!.pages.slice(0, -1)).cut).toBe(false);
  });

  it("stoppt bei genau 40.000 Zeichen nur für den Modelltext, die Tokenschätzung liest weiter (#3366)", async () => {
    const zeile = "Rechnung der Musterwerke, laufende Leistungen 1234 EUR\n";
    // 15 Seiten zu 2.639 Zeichen, 122 auf Seite 16, dazu 293 Zeichen für Seitenangaben und Trennzeilen.
    const seiten = Array.from({ length: 15 }, () => zeile.repeat(48));
    const pdf = textPdf([...seiten, `${zeile.repeat(2)}Summe 42 EUR`, RECHNUNG]);
    const modell = await pdfPageTexts(pdf);
    expect(modell?.pages).toHaveLength(16);
    expect(modell?.truncated).toBe(true);
    expect(textForModel(modell!.pages).text).toHaveLength(40_000);
    const schaetzung = await pdfPageTexts(pdf, 100);
    expect(schaetzung?.pages).toHaveLength(17);
    expect(schaetzung?.pages[16]).toContain("Rechnung RE-2026/0815");
    expect(schaetzung?.truncated).toBe(false);
  });

  it("liest den ersten brauchbaren Text auch hinter vielen leeren Seiten (#3366)", async () => {
    const pdf = textPdf([...Array.from({ length: 50 }, () => "KOPIE"), RECHNUNG]);
    const gelesen = await pdfPageTexts(pdf);
    expect(gelesen?.truncated).toBe(false);
    expect(textForModel(gelesen!.pages).text).toContain("--- Seite 51 ---\nNetzwerk Hosting GmbH");
  });

  it("liest die Textschicht je Seite, in der Reihenfolge der Seiten, und erkennt mehr Seiten als erlaubt", async () => {
    const pdf = textPdf([RECHNUNG, "", "Seite drei mit Zahlungsbedingungen: zahlbar binnen 14 Tagen ohne Abzug"]);
    const info = vi.spyOn(pdfDienst().leser, "info");
    const two = await pdfPageTexts(pdf, 2);
    expect(two?.truncated).toBe(true);
    expect(info).not.toHaveBeenCalled();
    expect(two?.pages).toHaveLength(2);
    expect(two?.pages[0]).toContain("Rechnung RE-2026/0815");
    expect(two?.pages[1]?.trim()).toBe("");
    const all = await pdfPageTexts(pdf, 3);
    expect(all?.truncated).toBe(false);
    expect(all?.pages[2]).toContain("Zahlungsbedingungen");
    const modell = textForModel(all!.pages);
    expect(modell.missingPages).toEqual([2]);
    expect(modell.text).toContain("--- Seite 3 ---");
  });

  it.each([0, 90, 180, 270])("ordnet bei %i° die separat gespeicherte Betragsspalte den richtigen Positionen zu", async (winkel) => {
    const pdf = textPdf([["Webhosting Business\nDomain im Dezember", "154,32 EUR\n12,00 EUR"]], 595, winkel);
    const gelesen = await pdfPageTexts(pdf, 1);
    expect(gelesen?.pages[0]?.split("\n").map((zeile) => zeile.replace(/ +/g, " "))).toEqual([
      "Webhosting Business 154,32 EUR",
      "Domain im Dezember 12,00 EUR",
    ]);
  });

  it("behält reine Scans als leere Seite", async () => {
    const gelesen = await pdfPageTexts(scanPdf(), 1);
    expect(gelesen?.pages).toEqual([""]);
    expect(textForModel(gelesen!.pages)).toEqual({ text: null, missingPages: [1], cut: false });
  });

  it("unterscheidet die Wortgrenze des Lesers von der Seitenzahl", async () => {
    const { leser } = pdfDienst();
    vi.spyOn(leser, "pageText").mockResolvedValueOnce({ width: 595, height: 842, lines: [], truncated: true });
    const gelesen = await pdfPageTexts(textPdf([RECHNUNG]), 1);
    expect(gelesen).toMatchObject({ cut: true, truncated: false });
  });

  it("liest für die Tokenschätzung auch Seiten jenseits der Vorschaugrenze", async () => {
    const pdf = textPdf(Array.from({ length: 51 }, (_, i) => `Seite ${i + 1}`));
    const gelesen = await pdfPageTexts(pdf, 100);
    expect(gelesen?.pages[50]).toBe("Seite 51");
    expect(gelesen?.truncated).toBe(false);
  });

  /** Die Frist von mitPdf läuft ab, während der Leser die zweite Seite liest, etwa unter Last im gemeinsamen Leser. */
  function fristBeiSeite2() {
    const frist = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(frist.signal);
    const { leser } = pdfDienst();
    const echt = leser.pageText.bind(leser);
    vi.spyOn(leser, "pageText")
      .mockImplementationOnce(echt)
      .mockImplementationOnce(async () => {
        frist.abort();
        throw new PdfError("aborted");
      });
  }

  // TDD-Review nach dem Merge von #3353: Für den Modelltext liest Haben alle Seiten bis zur Textgrenze, das dauert bei
  // langen PDFs unter Last länger als die Frist. Vorher kamen dann die ersten vier Seiten an, danach gar kein Text.
  it("behält für den Modelltext die bis zum Ablauf der Frist gelesenen Seiten (#3366)", async () => {
    fristBeiSeite2();
    const gelesen = await pdfPageTexts(textPdf([RECHNUNG, "Anlage Plan 2", "Anlage Plan 3"]));
    expect(gelesen).toMatchObject({ pages: [expect.stringContaining("Rechnung RE-2026/0815")], timedOut: true });
  });

  it("gibt der Tokenschätzung nach Ablauf der Frist keine halbe Seitenliste (#3366)", async () => {
    fristBeiSeite2();
    expect(await pdfPageTexts(textPdf([RECHNUNG, "Anlage Plan 2", "Anlage Plan 3"]), 100)).toBeNull();
  });

  it("meldet einen ausgelasteten Leser, statt den Beleg wie einen Scan ohne Text zu behandeln", async () => {
    vi.spyOn(pdfDienst().leser, "pageCount").mockRejectedValueOnce(new PdfError("busy"));
    await expect(pdfPageTexts(textPdf([RECHNUNG]), 2)).rejects.toMatchObject({ reason: "pdf-ausgelastet" });
  });

  it("begrenzt den Text aller Seiten zusammen auf 20 MiB", async () => {
    const achtMiB = "Ü".repeat(4 * 1024 * 1024);
    vi.spyOn(pdfDienst().leser, "pageText").mockResolvedValue({
      width: 595,
      height: 842,
      lines: [{ rotation: 0, words: [{ text: achtMiB, x: 50, y: 60, width: 200, height: 12 }] }],
      truncated: false,
    });
    expect((await pdfPageTexts(textPdf(["A", "B"]), 5))?.pages).toHaveLength(2);
    expect(await pdfPageTexts(textPdf(["A", "B", "C"]), 5)).toBeNull();
  });

  it("bei kaputter Datei: null statt Fehler", async () => {
    expect(await pdfPageTexts(new TextEncoder().encode("%PDF-1.4 kaputt"), 2)).toBeNull();
  });
});
