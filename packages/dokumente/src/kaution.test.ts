import { describe, expect, it } from "vitest";
import { KAUTIONEN, MIETE_MIT_KAUTION, STEUERFREI_MIT_KAUTION } from "./beispielrechnungen-kaution.ts";
import { toEInvoiceData } from "./daten.ts";
import { pdfData } from "./pdf.ts";
import { sampleDocument } from "./samples.ts";
import { validateForFormat } from "./validate.ts";

// Kaution auf Blatt und E-Rechnung (#1664): 100 € Miete, 19 € Umsatzsteuer, 200 € Kaution, zusammen 319 €

const ohneNbsp = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
const zeilen = (rows: { label: string; value: string }[]) => rows.map((r) => `${ohneNbsp(r.label)}: ${ohneNbsp(r.value)}`);

describe("Kaution auf dem Blatt", () => {
  it("steht zwischen Umsatzsteuer und Gesamtbetrag, ohne Steuersatz an der Position", () => {
    const data = pdfData(sampleDocument({ lines: MIETE_MIT_KAUTION }));
    expect(zeilen(data.totals.rows)).toEqual(["Summe netto: 100,00 €", "Umsatzsteuer 19 %: 19,00 €", "Kaution (ohne Umsatzsteuer): 200,00 €"]);
    expect(ohneNbsp(data.totals.gross.value)).toBe("319,00 €");
    expect(data.lines.map((l) => ohneNbsp(l.rate))).toEqual(["19 %", "–"]);
  });

  it("bei Bruttopreisen unter „darin enthalten“, und der Gesamtrabatt rechnet ohne sie", () => {
    const lines = [{ ...MIETE_MIT_KAUTION[0]!, unitPrice: 119_00 }, MIETE_MIT_KAUTION[1]!];
    const data = pdfData(sampleDocument({ lines, priceMode: "brutto", discount: { kind: "prozent", value: 1000 } }));
    expect(ohneNbsp(data.totals.rows[0]!.value)).toBe("119,00 €");
    expect(zeilen(data.totals.included!.rows).at(-1)).toBe("Kaution (ohne Umsatzsteuer): 200,00 €");
    expect(ohneNbsp(data.totals.gross.value)).toBe("307,10 €");
  });

  it("Kleinunternehmer: Netto und Kaution, keine Zeile zur Umsatzsteuer", () => {
    const data = pdfData(sampleDocument({ lines: STEUERFREI_MIT_KAUTION, taxTreatment: "kleinunternehmer" }));
    expect(zeilen(data.totals.rows)).toEqual(["Summe netto: 100,00 €", "Kaution (ohne Umsatzsteuer): 200,00 €"]);
  });
});

describe("Kaution in der E-Rechnung", () => {
  const gruppen = (doc: Parameters<typeof toEInvoiceData>[0]) =>
    toEInvoiceData(doc)["cac:TaxTotal"][0]!["cac:TaxSubtotal"]!.map((t) => [
      t["cac:TaxCategory"]["cbc:ID"],
      t["cbc:TaxableAmount"],
      t["cbc:TaxAmount"],
      t["cac:TaxCategory"]["cbc:TaxExemptionReason"],
    ]);

  it("Kategorie E mit eigenem Grund, Zahlbetrag samt Kaution", () => {
    const doc = sampleDocument({ format: "xrechnung-ubl", lines: MIETE_MIT_KAUTION });
    expect(gruppen(doc)).toEqual([
      ["S", "100.00", "19.00", undefined],
      ["E", "200.00", "0.00", "Kaution, kein Entgelt (§ 10 Abs. 1 UStG)"],
    ]);
    expect(toEInvoiceData(doc)["cac:LegalMonetaryTotal"]).toMatchObject({
      "cbc:LineExtensionAmount": "300.00",
      "cbc:TaxExclusiveAmount": "300.00",
      "cbc:TaxInclusiveAmount": "319.00",
      "cbc:PayableAmount": "319.00",
    });
  });

  it("neben einer steuerfreien Leistung eine gemeinsame Gruppe mit beiden Gründen", () => {
    const [gruppe, ...weitere] = gruppen(sampleDocument({ lines: STEUERFREI_MIT_KAUTION, taxTreatment: "kleinunternehmer" }));
    expect(weitere).toEqual([]);
    expect(gruppe!.slice(0, 3)).toEqual(["E", "300.00", "0.00"]);
    expect(gruppe![3]).toMatch(/§ 19.*; Kaution, kein Entgelt/);
  });

  it("neben einer Leistung zum Nullsatz zwei Gruppen", () => {
    expect(gruppen(sampleDocument({ lines: STEUERFREI_MIT_KAUTION })).map((g) => g.slice(0, 2))).toEqual([
      ["Z", "100.00"],
      ["E", "200.00"],
    ]);
  });

  it("bleibt mit ausgeblendetem Preis eine eigene Position statt Teil einer Pauschale", () => {
    const doc = sampleDocument({ lines: STEUERFREI_MIT_KAUTION });
    const namen = toEInvoiceData({ ...doc, lines: doc.lines.map((l) => ({ ...l, hidePrice: true })) })["cac:InvoiceLine"].map((l) => l["cac:Item"]["cbc:Name"]);
    expect(namen).toEqual(["Paket", "Kaution Lastenrad"]);
  });

  it.each(Object.entries(KAUTIONEN))("%s: vollständig", (_, doc) => {
    expect(validateForFormat(doc)).toEqual([]);
  });
});
