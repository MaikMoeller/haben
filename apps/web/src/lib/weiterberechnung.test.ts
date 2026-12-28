import { describe, expect, it } from "vitest";
import { freeCost, rechargeAmounts, rechargesOnCancellation, rechargeSource, rechargeStand, rechargeTitle, suggestedUnitPrice } from "./weiterberechnung.ts";

/* Texte und Beträge der Weiterberechnungen (#1519) */

const teil = (costCents: number, invoiceId: string | null = null, invoiceNumber: string | null = null) => ({ costCents, invoiceId, invoiceNumber });

describe("Weiterberechnung am Beleg (#1519)", () => {
  it("nennt, was weiterberechnet, noch abzurechnen und noch frei ist; der Rest ist keine Warnung", () => {
    const stand = (cost: number, teile: ReturnType<typeof teil>[]) => rechargeStand(cost, teile).replaceAll("\u00a0", " ");
    expect(stand(9_000, [])).toBe("Bis zu 90,00 € Kosten lassen sich weiterberechnen");
    expect(stand(9_000, [teil(5_000, "a")])).toBe("50,00 € von 90,00 € Kosten weiterberechnet, 40,00 € frei");
    expect(stand(9_000, [teil(5_000, "a"), teil(1_000)])).toBe("50,00 € von 90,00 € Kosten weiterberechnet, 10,00 € noch abzurechnen, 30,00 € frei");
    expect(stand(9_000, [teil(5_000, "a"), teil(4_000)])).toBe("50,00 € von 90,00 € Kosten weiterberechnet, 40,00 € noch abzurechnen");
    expect(stand(9_000, [teil(5_000, "a"), teil(4_000, "b")])).toBe("Vollständig weiterberechnet");
  });

  it("nennt den Beleg hinter einem Posten auch ohne Lieferant oder Nummer", () => {
    expect(rechargeSource({ supplierName: "Netzbedarf Vogel GmbH", documentNumber: "NV-118" })).toBe("Netzbedarf Vogel GmbH, NV-118");
    expect(rechargeSource({ supplierName: "", documentNumber: null })).toBe("ohne Lieferant");
  });

  it("rechnet den freien Rest", () => {
    expect(freeCost(9_000, [teil(5_000, "a"), teil(1_000)])).toBe(3_000);
  });

  it("verteilt den Kostenanteil auf die Menge, kaufmännisch gerundet", () => {
    expect(suggestedUnitPrice(50_000, 5_000)).toBe(10_000);
    expect(suggestedUnitPrice(10_000, 3_000)).toBe(3_333);
    expect(suggestedUnitPrice(1_000, 1_500)).toBe(667);
    expect(suggestedUnitPrice(null, 1_000)).toBeNull();
    expect(suggestedUnitPrice(1_000, 0)).toBeNull();
  });

  it("rechnet den Verkaufspreis der Menge wie die Rechnung", () => {
    expect(
      rechargeAmounts([
        { quantity: 3_000, unitPriceCents: 3_333 },
        { quantity: 500, unitPriceCents: 101 },
      ]),
    ).toBe(9_999 + 51);
    expect(rechargeTitle({ quantity: 1_500, unit: "Std.", description: "Beratung" })).toBe("1,5\u00a0Std. Beratung");
  });

  it("sagt vor dem Storno des Belegs, was für wen entfällt und welche Rechnung bleibt, jede einmal", () => {
    const an = (contactName: string, invoiceId: string | null = null, invoiceNumber: string | null = null) => ({
      contactName,
      invoiceId,
      invoiceNumber,
      quantity: 5_000,
      unitPriceCents: 1_200,
    });
    const satz = (...teile: ReturnType<typeof an>[]) => rechargesOnCancellation(teile)?.replaceAll("\u00a0", " ");
    const pruefen = "Prüfe danach, ob du das noch so berechnen willst.";
    expect(rechargesOnCancellation([])).toBeNull();
    expect(satz(an("Nordwerk"))).toBe("Die offene Weiterberechnung an Nordwerk über 60,00 € netto entfällt.");
    expect(satz(an("Nordwerk"), an("Rheinpixel"))).toBe("2 offene Weiterberechnungen über zusammen 120,00 € netto entfallen.");
    expect(satz(an("Nordwerk", "a", "2026-004"), an("Nordwerk", "a", "2026-004"), an("Rheinpixel", "b"))).toBe(
      `Bestehen bleibt: Rechnung 2026-004 an Nordwerk, Rechnungsentwurf an Rheinpixel. ${pruefen}`,
    );
    expect(satz(an("Nordwerk", "a", "2026-004"), an("Rheinpixel"))).toBe(
      `Die offene Weiterberechnung an Rheinpixel über 60,00 € netto entfällt. Bestehen bleibt: Rechnung 2026-004 an Nordwerk. ${pruefen}`,
    );
  });
});
