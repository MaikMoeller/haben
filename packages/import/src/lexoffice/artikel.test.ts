import { describe, expect, it } from "vitest";
import { mapLexArticle } from "./artikel.ts";

const article = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  title: " Beratung ",
  description: "Erste Zeile\nZweite Zeile",
  type: "SERVICE",
  articleNumber: "L-1",
  note: "intern",
  unitName: "Stunde",
  archived: false,
  price: { netPrice: 80, grossPrice: 95.2, leadingPrice: "NET", taxRate: 19 },
  ...over,
});

describe("mapLexArticle", () => {
  it("übernimmt Felder, Einheit und den Nettopreis in Cent", () => {
    expect(mapLexArticle(article())).toEqual({
      ok: true,
      article: {
        externalId: "a1",
        number: "L-1",
        description: "Beratung",
        detail: "Erste Zeile\nZweite Zeile",
        unit: "Std.",
        unitPrice: 8000,
        taxRate: 1900,
        priceIncludesTax: false,
        note: "intern",
        archived: false,
      },
    });
  });

  it("nimmt den Bruttopreis, wenn er führt, und kennt Archivierte und eigene Einheiten", () => {
    const price = { netPrice: 8.4, grossPrice: 9, leadingPrice: "GROSS", taxRate: 7 };
    expect(mapLexArticle(article({ price, archived: true, unitName: "UE" }), ["UE"])).toMatchObject({
      ok: true,
      article: { unitPrice: 900, priceIncludesTax: true, taxRate: 700, unit: "UE", archived: true },
    });
  });

  it.each([
    [{ title: "  " }, "Bezeichnung fehlt"],
    [{ unitName: "Palette" }, "Einheit „Palette“"],
    [{ price: { netPrice: 1, leadingPrice: "NET", taxRate: 16 } }, "Steuersatz 16 %"],
    [{ price: { leadingPrice: "NET", taxRate: 19 } }, "Preis fehlt"],
    [{ price: null }, "Preis fehlt"],
    [{ title: "x".repeat(501) }, "Bezeichnung länger"],
  ])("lässt %o mit Grund draußen", (over, reason) => {
    expect(mapLexArticle(article(over))).toEqual({ ok: false, reason: expect.stringContaining(reason) });
  });
});
