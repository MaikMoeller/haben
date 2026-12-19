import { createPdfReader, type PdfSource } from "@speicherstadt/pdf";
import { afterAll, describe, expect, it } from "vitest";
import { scanPdf, textPdf } from "./test-text-pdf.ts";
import { ersteSeite, vorschaubilder } from "./vorschaubild.ts";

const leser = createPdfReader();
afterAll(() => leser.close());
const vorschaubild = vorschaubilder((quelle) => ersteSeite(leser, quelle));

const zaehlend = () => {
  const aufrufe: string[] = [];
  const wandeln = async ({ key, load }: PdfSource) => {
    aufrufe.push(key);
    return load();
  };
  return { aufrufe, bild: vorschaubilder(wandeln, 2) };
};
const datei = (n: number) => async () => new Uint8Array([n]);

describe("Vorschaubild der Listen (#2253)", () => {
  it("behält das Bild", async () => {
    const { aufrufe, bild } = zaehlend();
    await bild("a", datei(1));
    await bild("a", datei(1));
    expect(aufrufe).toEqual(["a"]);
  });

  it("verdrängt das am längsten nicht benutzte Bild", async () => {
    const { aufrufe, bild } = zaehlend();
    for (const n of [1, 2, 1, 3, 1, 2]) await bild(`k${n}`, datei(n));
    expect(aufrufe).toEqual(["k1", "k2", "k3", "k2"]);
  });

  it("wandelt höchstens zwei PDFs zugleich um", async () => {
    let jetzt = 0;
    let hoechstens = 0;
    const bild = vorschaubilder(async ({ load }) => {
      hoechstens = Math.max(hoechstens, ++jetzt);
      await new Promise((weiter) => setTimeout(weiter, 5));
      jetzt--;
      return load();
    });
    await Promise.all([1, 2, 3, 4, 5].map((n) => bild(`k${n}`, datei(n))));
    expect(hoechstens).toBe(2);
  });

  it("wandelt eine Datei, die gerade umgewandelt wird oder wartet, nicht ein zweites Mal um", async () => {
    const aufrufe: number[] = [];
    const bild = vorschaubilder(async ({ load }) => {
      const pdf = await load();
      aufrufe.push(pdf[0]!);
      await new Promise((weiter) => setTimeout(weiter, 5));
      return pdf;
    });
    await Promise.all([1, 2, 3, 3, 1].map((n) => bild(`k${n}`, datei(n))));
    expect(aufrufe).toEqual([1, 2, 3]);
  });

  it("zeigt bei mehreren Seiten nur die erste", async () => {
    const erste = await vorschaubild("einzeln", async () => textPdf(["Erste"]));
    const mehrere = await vorschaubild("mehrere", async () => textPdf(["Erste", "Zweite"]));
    expect(mehrere).toEqual(erste);
  });

  it.each([
    ["Hochformat", textPdf(["Rechnung"]), 113, 160],
    ["Querformat", scanPdf(), 160, 23],
    ["Schmaler Beleg", textPdf(["Bon"], 201), 38, 160],
  ] as const)("%s: liefert ein maßstabsgerechtes PNG", async (name, pdf, breite, hoehe) => {
    const png = Buffer.from(await vorschaubild(name, async () => pdf));
    expect(png.toString("ascii", 1, 4)).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([breite, hoehe]);
  });

  it("wirft bei einem beschädigten PDF und erlaubt einen neuen Versuch", async () => {
    await expect(vorschaubild("kaputt", datei(1))).rejects.toThrow();
    await expect(vorschaubild("kaputt", async () => textPdf(["Lesbar"]))).resolves.toBeInstanceOf(Uint8Array);
  });
});
