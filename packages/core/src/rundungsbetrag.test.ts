import { describe, expect, it } from "vitest";
import { computeInvoice } from "./invoice.ts";
import { centImBeleg, mitRundung, rundungsProblem, taxesMitRundung } from "./rundungsbetrag.ts";

const satz = (rate: number, base: number, tax: number) => ({ rate, base, tax });

describe("Rundungsbetrag (BT-114, #4610)", () => {
  it("legt den Cent auf die Bemessungsgrundlage, die Steuer bleibt", () => {
    expect(taxesMitRundung([satz(1900, 3678, 699)], 1)).toEqual([satz(1900, 3679, 699)]);
    expect(taxesMitRundung([satz(1900, 3678, 699)], -1)).toEqual([satz(1900, 3677, 699)]);
    expect(taxesMitRundung([satz(1900, -3678, -699)], -1)).toEqual([satz(1900, -3679, -699)]);
  });

  it("nimmt bei mehreren Sätzen den mit dem größten Bruttobetrag, auch beim Storno", () => {
    const rechnung = [satz(1900, 1000, 190), satz(700, 5000, 350), satz(0, 100, 0)];
    expect(taxesMitRundung(rechnung, 1)[1]).toEqual(satz(700, 5001, 350));
    const storno = rechnung.map((t) => satz(t.rate, -t.base, -t.tax));
    expect(taxesMitRundung(storno, -1)[1]).toEqual(satz(700, -5001, -350));
  });

  it("ändert ohne Rundungsbetrag nichts", () => {
    const taxes = [satz(1900, 3678, 699)];
    expect(taxesMitRundung(taxes, 0)).toEqual(taxes);
  });

  it("bucht auch einen Betrag, den Netto und Steuer allein nicht ergeben", () => {
    // 1,03 € netto und 0,20 € Steuer, Rundung −1 Cent: 1,02 € mit 0,20 € Steuer rechnet computeInvoice nicht
    const { totals, lineNets } = computeInvoice([{ quantity: 1000, unitPrice: 103, taxRate: 1900 }], "netto");
    const rechnung = { totals, lines: [{ taxRate: 1900, unitPrice: 103, net: lineNets[0]! }] };
    const mit = mitRundung(rechnung, -1);
    expect(mit.totals).toEqual({ net: 102, tax: 20, gross: 122, taxes: [satz(1900, 102, 20)] });
    expect(mit.lines).toEqual([{ taxRate: 1900, unitPrice: 102, net: 102 }]);
  });

  it("erhöht im Bruttomodus den Bruttopreis der Zeile um den Cent", () => {
    const rechnung = { totals: { net: 3678, tax: 699, gross: 4377, taxes: [satz(1900, 3678, 699)] }, lines: [{ taxRate: 1900, unitPrice: 4377, net: 3678 }] };
    expect(mitRundung(rechnung, 1).lines).toEqual([{ taxRate: 1900, unitPrice: 4378, net: 3679 }]);
  });

  it("lehnt ab einem Euro ab", () => {
    expect(rundungsProblem(99)).toBeNull();
    expect(rundungsProblem(-99)).toBeNull();
    expect(rundungsProblem(100)).toContain("BT-114");
    expect(rundungsProblem(-100)).toContain("unter 1,00");
  });

  it("findet den Cent, den Haben auf eine Rechnung gelegt hat", () => {
    const gedruckt = [satz(1900, 3678, 699)];
    expect(centImBeleg(gedruckt, [satz(1900, 3679, 699)])).toEqual(new Map([[1900, 1]]));
    // vor #4610 übernommen: Haben führt die Beträge wie gedruckt
    expect(centImBeleg(gedruckt, gedruckt)).toEqual(new Map());
  });
});
