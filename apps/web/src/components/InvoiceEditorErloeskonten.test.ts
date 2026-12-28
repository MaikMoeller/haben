import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvoiceEditorErloeskonten } from "./InvoiceEditorErloeskonten.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

describe("Hinweis auf ein weggefallenes Erlöskonto (#1281)", () => {
  /** Positionen mit gewähltem Konto; `passt` sagt, ob es nach Steuer und Rechnungsart noch gilt */
  const hinweis = (passt: boolean[]) => {
    const lines = passt.map((_, i) => ({ key: `p${i}`, description: "Workshop", taxRate: 1900, ownAccountId: "konto" }));
    const parsed = lines.map((line, i) => ({ ...line, ownAccountId: passt[i] ? "konto" : null }));
    const editor = { quote: false, replaces: null, lines, parsed, erloeskonten: [], groupedNumbering: false } as unknown as InvoiceEditorModel;
    return renderToStaticMarkup(createElement(InvoiceEditorErloeskonten, { editor }));
  };

  it("die Live-Region steht schon vor dem Hinweis da, sonst sagt ihn kein Screenreader an", () => {
    expect(hinweis([true])).toMatch(/^<p [^>]*aria-live="polite"[^>]*><\/p>$/);
  });

  it("nennt eine und mehrere Positionen", () => {
    expect(hinweis([false])).toContain("Das Erlöskonto von Position 1 passt nicht mehr");
    expect(hinweis([false, true, false])).toContain("Das Erlöskonto von den Positionen 1, 3 passt nicht mehr");
  });
});
