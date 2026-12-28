import { eroeffnungsbilanz } from "@haben/core";
import { describe, expect, it } from "vitest";
import { buildEroeffnungsbilanzPdf, eroeffnungsbilanzPdfData } from "./eroeffnungsbilanz.ts";
import { lesbar } from "./test-pdf.ts";

const FIRMA = { name: "Nordlicht Software GmbH", sitz: "Bremen", registergericht: "", registernummer: "" };
const bilanz = (eingefordert: number, firma = FIRMA) => eroeffnungsbilanz(firma, { tag: "2026-09-15", stammkapital: 2_500_000, eingefordert });

describe("PDF der Eröffnungsbilanz (#4172)", () => {
  it("voll eingefordert: Forderung gegen gezeichnetes Kapital, beide Seiten gleich, mit Gründungstag", () => {
    const data = eroeffnungsbilanzPdfData(bilanz(2_500_000));
    expect(data.title).toBe("Eröffnungsbilanz zum 15.09.2026");
    expect(data.kopf).toEqual(["Sitz: Bremen"]);
    expect(data.aktiva.map((z) => z.betrag)).toEqual(["25.000,00", "25.000,00"]);
    expect(data.passiva).toEqual([{ label: "A. Eigenkapital: Gezeichnetes Kapital", betrag: "25.000,00", vorjahr: "" }]);
    expect([data.summeAktiva.betrag, data.summePassiva.betrag]).toEqual(["25.000,00", "25.000,00"]);
  });

  it("teilweise eingefordert: der Rest offen vom gezeichneten Kapital abgesetzt (§ 272 Abs. 1 HGB)", () => {
    const data = eroeffnungsbilanzPdfData(bilanz(1_250_000));
    expect(data.passiva.map((z) => [z.label, z.betrag])).toEqual([
      ["A. Eigenkapital: Eingefordertes Kapital", "12.500,00"],
      ["Gezeichnetes Kapital", "25.000,00"],
      ["abzüglich nicht eingeforderter ausstehender Einlagen", "-12.500,00"],
    ]);
    expect([data.summeAktiva.betrag, data.summePassiva.betrag]).toEqual(["12.500,00", "12.500,00"]);
  });

  it("nennt das Register, sobald es in den Firmendaten steht, und erzeugt ein PDF mit Titel", async () => {
    const eingetragen = bilanz(1_250_000, { ...FIRMA, registergericht: "Amtsgericht Bremen", registernummer: "HRB 12345 HB" });
    expect(eroeffnungsbilanzPdfData(eingetragen).kopf[1]).toBe("Registergericht: Amtsgericht Bremen, HRB 12345 HB");
    const pdf = buildEroeffnungsbilanzPdf(eingetragen, "2026-10-04");
    expect(await lesbar(pdf)).toEqual({ h1: ["Eröffnungsbilanz zum 15.09.2026"], bilder: [], fenstertitel: true });
  });
});
