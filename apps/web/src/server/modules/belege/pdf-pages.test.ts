import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { pdfDienst, schliesseBelegseiten } from "./pdf-dienst.ts";
import { pdfToPageImages } from "./pdf-pages.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

vi.mock("../../env.ts", () => ({ env: () => ({}) }));

afterAll(schliesseBelegseiten);
afterEach(() => {
  vi.restoreAllMocks();
});

/** Im Produktivbetrieb können Leser und KI-Auslesung aus verschiedenen Server-Bundles kommen. */
async function leserFehler(code: "timeout" | "busy") {
  vi.resetModules();
  const { PdfError } = await import("@speicherstadt/pdf");
  return new PdfError(code);
}

function pruefePng(bild: Uint8Array, breite: number, hoehe: number) {
  const png = Buffer.from(bild);
  expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([breite, hoehe]);
}

describe("PDF in Seitenbilder für die KI-Auslesung", () => {
  it("liefert die Seiten in Reihenfolge als PNG mit 1600 Pixeln an der langen Kante", async () => {
    const { pages, truncated } = await pdfToPageImages(textPdf(["Eins", "Zwei"]), 4);
    expect(truncated).toBe(false);
    expect(pages).toHaveLength(2);
    for (const page of pages) pruefePng(page, 1131, 1600);
    const erste = await pdfToPageImages(textPdf(["Eins"]), 1);
    expect(Buffer.from(pages[0]!).equals(erste.pages[0]!)).toBe(true);
    expect(Buffer.from(pages[1]!).equals(erste.pages[0]!)).toBe(false);
  });

  it.each([2, 3])("meldet bei %i Seiten nur tatsächlich abgeschnittene Seiten", async (anzahl) => {
    const info = vi.spyOn(pdfDienst().leser, "info");
    const { pages, truncated } = await pdfToPageImages(textPdf(["A", "B", "C"].slice(0, anzahl)), 2, 160);
    expect(pages).toHaveLength(2);
    expect(truncated).toBe(anzahl > 2);
    expect(info).not.toHaveBeenCalled();
    for (const page of pages) pruefePng(page, 113, 160);
  });

  it("liefert auch einen querformatigen Scan als PNG", async () => {
    const { pages } = await pdfToPageImages(scanPdf(), 1, 600);
    pruefePng(pages[0]!, 600, 86);
  });

  it("bricht auch während der Wartezeit ab und fordert danach keine Bilder an", async () => {
    const { leser } = pdfDienst();
    const zeitlimit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(zeitlimit.signal);
    let freigeben!: () => void;
    const warten = new Promise<void>((weiter) => {
      freigeben = weiter;
    });
    const davor = leser.info({
      key: "blockiert",
      load: async () => {
        await warten;
        return textPdf(["Davor"]);
      },
    });
    const zaehlen = vi.spyOn(leser, "pageCount");
    const bild = vi.spyOn(leser, "pageImage");
    const lauf = pdfToPageImages(textPdf(["Test"]), 1);
    const laden = vi.spyOn(zaehlen.mock.calls[0]![0], "load");
    zeitlimit.abort();
    try {
      await expect(lauf).rejects.toMatchObject({ reason: "pdf-zeitueberschreitung" });
    } finally {
      freigeben();
      await davor;
    }
    await leser.info({ key: "danach", load: () => textPdf(["Danach"]) });
    expect(laden).not.toHaveBeenCalled();
    expect(bild).not.toHaveBeenCalled();
  });

  it("bricht auch ein laufendes Seitenbild beim Zeitlimit der gesamten Auslesung ab", async () => {
    const { leser } = pdfDienst();
    const zeitlimit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(zeitlimit.signal);
    const rendern = leser.pageImage;
    vi.spyOn(leser, "pageImage").mockImplementationOnce((...args) => {
      const bild = rendern(...args);
      zeitlimit.abort();
      return bild;
    });
    await expect(pdfToPageImages(textPdf(["Rechnung"]), 1, 160)).rejects.toMatchObject({ reason: "pdf-zeitueberschreitung" });
  });

  it("meldet auch das eigene Zeitlimit des Lesers beim Rendern einer Seite", async () => {
    vi.spyOn(pdfDienst().leser, "pageImage").mockRejectedValueOnce(await leserFehler("timeout"));
    await expect(pdfToPageImages(textPdf(["Test"]), 1)).rejects.toMatchObject({ reason: "pdf-zeitueberschreitung" });
  });

  it("bittet bei voller Warteschlange um einen späteren Versuch", async () => {
    vi.spyOn(pdfDienst().leser, "pageCount").mockRejectedValueOnce(await leserFehler("busy"));
    await expect(pdfToPageImages(textPdf(["Rechnung"]), 1)).rejects.toMatchObject({
      reason: "pdf-ausgelastet",
      message: expect.stringMatching(/später erneut/),
    });
  });

  it("meldet einen Lesefehler ohne Beleginhalt", async () => {
    const lauf = pdfToPageImages(new TextEncoder().encode("%PDF-1.7 vertrauliche Rechnungsnummer"), 2);
    await expect(lauf).rejects.toMatchObject({ reason: "pdf-unlesbar", message: expect.stringMatching(/nicht in Bilder umwandeln/) });
    await expect(lauf).rejects.not.toThrow(/vertraulich|Rechnungsnummer/);
  });
});
