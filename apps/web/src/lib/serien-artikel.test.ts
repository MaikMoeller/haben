import { describe, expect, it } from "vitest";
import type { ArticleOption } from "../components/ArticleCombobox.tsx";
import { lineWithArticle } from "./artikel-position.ts";
import { emptyLine, type LineState } from "./editor-lines.ts";
import { ohneRabatt, rabattNichtUebernommen } from "./serien-artikel.ts";

/*
 * Artikel in der Vorlage einer wiederkehrenden Rechnung (#3826): Sie hat keinen Positionsrabatt. Ein Rabatt je Kunde aus
 * dem Katalog darf deshalb weder unsichtbar in der Position stehen noch unbemerkt fehlen.
 */

const KUNDE = "kunde-1";
const artikel = (patch: Partial<ArticleOption> = {}): ArticleOption => ({
  id: "artikel-1",
  number: "W-100",
  description: "Wartung",
  detail: "",
  descriptionEn: "Maintenance",
  detailEn: "",
  unit: "Std.",
  unitPrice: 20_000,
  taxRate: 1900,
  priceIncludesTax: false,
  arbeitskosten: false,
  requiredFields: [],
  arbeitsanteil: null,
  discounts: [{ contactId: KUNDE, discount: { kind: "prozent", value: 1000 } }],
  ...patch,
});

type Preise = { mode?: "netto" | "brutto" | null; contactId?: string };
const eingefuegt = (a: ArticleOption, { language = "de", mode = "netto" }: Preise & { language?: "de" | "en" } = {}): LineState =>
  ohneRabatt(lineWithArticle(emptyLine("Psch.", 1900), a, KUNDE, language, mode, null));
const hinweis = (line: LineState, articles: ArticleOption[], { mode = "netto", contactId = KUNDE }: Preise = {}) =>
  rabattNichtUebernommen(line, { articles, contactId, mode });

describe("Position der Vorlage aus einem Artikel mit Rabatt je Kunde", () => {
  it("trägt keinen Rabatt, auch keinen je Einheit, der bei einer neuen Menge zurückkäme", () => {
    const line = eingefuegt(artikel({ discounts: [{ contactId: KUNDE, discount: { kind: "betrag", value: 500 } }] }));
    expect(line).toMatchObject({ description: "Wartung", itemNumber: "W-100", unit: "Std.", unitPrice: "200,00", taxRate: 1900, discount: "" });
    expect(line.discountPerUnit).toBeUndefined();
  });

  it("nennt den Prozentsatz und den Einzelpreis nach Rabatt", () => {
    expect(hinweis(eingefuegt(artikel()), [artikel()])).toEqual({ rabatt: "10\u00a0%", einzelpreis: 18_000 });
  });

  it("nennt einen Betrag je Einheit, unabhängig von der Menge", () => {
    const a = artikel({ discounts: [{ contactId: KUNDE, discount: { kind: "betrag", value: 500 } }] });
    expect(hinweis({ ...eingefuegt(a), quantity: "3" }, [a])).toEqual({ rabatt: "5,00\u00a0€ je Einheit", einzelpreis: 19_500 });
  });

  it("rechnet Preis und Betrag in die Preisart der Vorlage um", () => {
    const a = artikel({ discounts: [{ contactId: KUNDE, discount: { kind: "betrag", value: 1000 } }] });
    const line = eingefuegt(a, { mode: "brutto" });
    expect(line.unitPrice).toBe("238,00");
    expect(hinweis(line, [a], { mode: "brutto" })).toEqual({ rabatt: "11,90\u00a0€ je Einheit", einzelpreis: 22_610 });
  });

  // Der Text bleibt, wie er eingefügt wurde, auch wenn der Kunde später auf eine andere Sprache umgestellt wird
  it("erkennt den Artikel auch an seinem englischen Text", () => {
    const line = eingefuegt(artikel(), { language: "en" });
    expect(line.description).toBe("Maintenance");
    expect(hinweis(line, [artikel()])).toEqual({ rabatt: "10\u00a0%", einzelpreis: 18_000 });
  });

  it("findet den Artikel mit Rabatt auch hinter einem gleichnamigen ohne Rabatt", () => {
    expect(hinweis(eingefuegt(artikel()), [artikel({ id: "artikel-2", discounts: [] }), artikel()])).not.toBeNull();
  });

  it.each<[string, Partial<LineState>]>([
    ["der Preis geändert ist", { unitPrice: "180,00" }],
    ["die Bezeichnung geändert ist", { description: "Wartung vor Ort" }],
    ["die Artikelnummer geändert ist", { itemNumber: "W-200" }],
  ])("schweigt, sobald %s", (_fall, patch) => {
    expect(hinweis({ ...eingefuegt(artikel()), ...patch }, [artikel()])).toBeNull();
  });

  it("schweigt bei einem anderen Kunden, ohne Rabatt und bei einem Artikel zu 0,00 €", () => {
    expect(hinweis(eingefuegt(artikel()), [artikel()], { contactId: "kunde-2" })).toBeNull();
    expect(hinweis(eingefuegt(artikel()), [artikel({ discounts: [] })])).toBeNull();
    const umsonst = artikel({ unitPrice: 0 });
    expect(hinweis(eingefuegt(umsonst), [umsonst])).toBeNull();
  });

  it("schweigt, wenn der Rabatt gerundet nichts am Einzelpreis ändert", () => {
    const klein = artikel({ unitPrice: 4 });
    expect(hinweis(eingefuegt(klein), [klein])).toBeNull();
  });
});
