import { dunningAmounts } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../server/functions/dunning.ts", () => ({ getDunningDraft: () => undefined }));
const { ClaimTotals, interestOptions, levelOptions } = await import("./-dunning-cards.tsx");

const amounts = (input: Partial<Parameters<typeof dunningAmounts>[0]> = {}) =>
  dunningAmounts({ open: 100_000, dueDate: "2026-11-30", date: "2026-12-15", fee: 500, flatFee: false, interestRate: null, ...input });
const text = (markup: string) =>
  markup
    .replace(/<\/tr>/g, "|")
    .replace(/<\/th>/g, ": ")
    .replace(/<[^>]+>/g, "")
    .replace(/ /g, " ");
const totals = (a: ReturnType<typeof amounts>) => text(renderToStaticMarkup(createElement(ClaimTotals, { amounts: a })));

describe("Auswahlen des Mahnungseditors", () => {
  it("stellt Stufen vor der nächsten ausgegraut mit Grund ans Ende", () => {
    expect(levelOptions(2, "Schon gemahnt.").map((o) => [o.label, o.disabledReason])).toEqual([
      ["1. Mahnung", undefined],
      ["Letzte Mahnung", undefined],
      ["Zahlungserinnerung", "Schon gemahnt."],
    ]);
    expect(levelOptions(1, null).every((o) => o.disabledReason === undefined)).toBe(true);
  });

  it("nennt den Zinssatz je Kundenart aus dem Basiszinssatz, auch aus einem negativen", () => {
    const sentences = (rate: number | null) => interestOptions(rate).map((o) => o.description);
    expect(sentences(127)).toEqual([undefined, "10,27 % im Jahr, Basiszinssatz plus 9 Prozentpunkte", "6,27 % im Jahr, Basiszinssatz plus 5 Prozentpunkte"]);
    expect(sentences(-88)[2]).toBe("4,12 % im Jahr, Basiszinssatz plus 5 Prozentpunkte");
    expect(sentences(null)).toEqual([undefined, undefined, undefined]);
  });
});

describe("Forderung im Mahnungseditor", () => {
  it("zeigt nur, was gefordert wird", () => {
    expect(totals(amounts({ fee: 0 }))).toBe("Offener Rechnungsbetrag: 1.000,00 €|Zu zahlen: 1.000,00 €|");
    expect(totals(amounts())).toBe("Offener Rechnungsbetrag: 1.000,00 €|Mahngebühr: 5,00 €|Zu zahlen: 1.005,00 €|");
  });

  it("rechnet die Gebühr auf die Pauschale an und zählt die Zinstage, einen Tag in der Einzahl", () => {
    expect(totals(amounts({ flatFee: true, interestRate: 1027 }))).toBe(
      "Offener Rechnungsbetrag: 1.000,00 €|Verzugspauschale: 40,00 €|Zinsen 10,27 % für 15 Tage: 4,22 €|Zu zahlen: 1.044,22 €|",
    );
    expect(totals(amounts({ fee: 5_000, flatFee: true }))).toBe(
      "Offener Rechnungsbetrag: 1.000,00 €|Mahngebühr, soweit über der Pauschale: 10,00 €|Verzugspauschale: 40,00 €|Zu zahlen: 1.050,00 €|",
    );
    expect(totals(amounts({ date: "2026-12-01", interestRate: 1027 }))).toContain("Zinsen 10,27 % für 1 Tag: 0,28 €");
  });
});
