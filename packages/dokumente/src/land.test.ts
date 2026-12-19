import { describe, expect, it } from "vitest";
import { footerColumns, pdfData } from "./pdf.ts";
import { sampleBuyer, sampleDocument, sampleSeller, zeroRateLines } from "./samples.ts";
import { validateForFormat } from "./validate.ts";
import { buildEInvoice } from "./xml.ts";

const rechnung = (sellerLand: string) => ({
  ...sampleDocument({
    format: "xrechnung-ubl",
    buyer: { ...sampleBuyer, strasse: "Voorbeeldstraat 3", plz: "1012 AB", ort: "Amsterdam", land: "NL", ustId: "NL123456789B01" },
    lines: zeroRateLines,
    taxTreatment: "reverse_charge",
  }),
  seller: { ...sampleSeller, land: sellerLand },
});
const inlandSperre = "Reverse Charge gilt nur für Kunden im EU-Ausland";

describe("Inland der E-Rechnung ist das Land des Ausstellers (BT-40)", () => {
  it("validateForFormat", () => {
    expect(validateForFormat(rechnung("DE"))).toEqual([]);
    expect(validateForFormat(rechnung("NL"))).toEqual([inlandSperre]);
  });

  it("buildEInvoice", async () => {
    await expect(buildEInvoice(rechnung("NL"))).rejects.toThrow(inlandSperre);
    expect((await buildEInvoice(rechnung("DE"))).xml).toContain("NL123456789B01");
  });
});

describe("Länderzeile der Anschrift richtet sich nach dem Ausstellerland (BT-40)", () => {
  const beleg = (buyerLand: string) => ({
    ...sampleDocument({ buyer: { ...sampleBuyer, land: buyerLand } }),
    seller: { ...sampleSeller, land: "NL" },
  });
  const empfaenger = (buyerLand: string) => (pdfData(beleg(buyerLand)) as { recipient: string[] }).recipient.join("|");

  it("ohne Länderzeile im Inland, mit Länderzeile im Ausland", () => {
    expect(empfaenger("NL")).not.toContain("NIEDERLANDE");
    expect(empfaenger("DE")).toContain("DEUTSCHLAND");
  });

  it("eigene Anschrift im Fuß ohne Länderzeile", () => {
    expect(
      footerColumns({ ...sampleSeller, land: "NL" })
        .flat()
        .join("|"),
    ).not.toContain("NIEDERLANDE");
  });
});
