import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyLine, parseLine } from "../lib/editor-lines.ts";
import type { InvoiceEditorFigures } from "./use-invoice-editor-figures.ts";

const { saveArticle } = vi.hoisted(() => ({ saveArticle: vi.fn() }));
vi.mock("../server/functions/articles.ts", () => ({ saveArticle }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));

import { useInvoiceEditorArticles } from "./use-invoice-editor-articles.ts";

/* Eine Position wird zum Artikel und nimmt ihren Arbeitsanteil nach § 35a EStG (#3620) und die Pflichtfelder (#1142) mit */

const setNewArticle = vi.fn();
const editor = {
  grossPrices: false,
  showsVat: true,
  priceMode: "netto",
  fixedRate: null,
  run: (action: () => Promise<void>) => action(),
  reload: async () => undefined,
  setNewArticle,
  articles: [{ number: "NB-14", description: "Notebook 14 Zoll", requiredFields: ["Seriennummer"] }],
} as unknown as InvoiceEditorFigures;
const position = { ...emptyLine("Stk.", 1900), description: "Rauchwarnmelder mit Montage", unitPrice: "40,00", arbeitskosten: true };

describe("Artikel aus einer Position (#3620)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("„Als Artikel speichern“ übernimmt den Arbeitsanteil", () => {
    useInvoiceEditorArticles(editor).storeAsArticle(parseLine({ ...position, arbeitsanteil: "24,00" }));
    const anteil = { arbeitskosten: true, arbeitsanteil: { kind: "betrag", value: 2400 } };
    expect(saveArticle).toHaveBeenCalledExactlyOnceWith({ data: { id: null, article: expect.objectContaining(anteil) } });
  });

  it("„Neuer Artikel“ füllt den Anteil wie eingegeben vor, auch einen noch leeren", () => {
    const { openNewArticle } = useInvoiceEditorArticles(editor);
    for (const arbeitsanteil of ["24,00", ""]) {
      openNewArticle({ ...position, arbeitsanteil }, "Rauchwarnmelder");
      expect(setNewArticle).toHaveBeenLastCalledWith(expect.objectContaining({ prefill: expect.objectContaining({ arbeitskosten: true, arbeitsanteil }) }));
    }
  });
});

describe("Artikel aus einer Position mit Pflichtfeldern (#1142)", () => {
  beforeEach(() => vi.clearAllMocks());

  const notebook = {
    ...emptyLine("Stk.", 1900),
    itemNumber: "NB-14",
    description: "Notebook 14 Zoll",
    detail: "16 GB\nSeriennummer: A1",
    unitPrice: "1.499,00",
  };
  const ohneSeriennummer = { detail: "16 GB", requiredFields: ["Seriennummer"] };

  it("„Als Artikel speichern“ nimmt die Pflichtfelder in den Katalog, nicht die Seriennummer des Kunden", () => {
    useInvoiceEditorArticles(editor).storeAsArticle(parseLine(notebook));
    expect(saveArticle).toHaveBeenCalledExactlyOnceWith({ data: { id: null, article: expect.objectContaining(ohneSeriennummer) } });
  });

  it("„Neuer Artikel“ füllt ebenso vor", () => {
    useInvoiceEditorArticles(editor).openNewArticle(notebook, "Notebook 14 Zoll");
    expect(setNewArticle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefill: expect.objectContaining(ohneSeriennummer) }));
  });
});
