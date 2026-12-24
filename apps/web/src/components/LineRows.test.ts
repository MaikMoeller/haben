import type { QuoteLineKind } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Ohne dnd-kit: Hier geht es um die Reihenfolge der Zeilen, jede ist ihr eigener Block; das Verschieben prüft positionszeilen.test.ts
vi.mock("../lib/use-sortable-list.tsx", () => ({
  useSortableList: ({ items }: { items: unknown[] }) => ({ blocks: items.map((_, i) => ({ id: `${i}`, index: i, start: i, length: 1 })) }),
  SortableList: ({ children }: { children: ReactNode }) => children,
  SortableBlock: ({ children }: { children: (griff: object) => ReactNode }) => children({}),
}));
vi.mock("./LineHandle.tsx", () => ({ LineHandle: () => null }));

const { LineRows } = await import("./LineRows.tsx");

type Zeile = { key: number; heading: string | null; textAfter: string | null; subtotalAfter: boolean; kind?: QuoteLineKind | null };
const zeile = (key: number, mehr: Partial<Zeile> = {}): Zeile => ({ key, heading: null, textAfter: null, subtotalAfter: false, ...mehr });

const seite = (lines: Zeile[]) =>
  renderToStaticMarkup(
    createElement(LineRows<Zeile>, {
      lines,
      setLines: () => {},
      nummern: lines.map((_, i) => String(i + 1)),
      grouped: false,
      subtotals: lines.map(() => 0),
      updateHeading: () => {},
      updateTextAfter: () => {},
      removeLayout: () => {},
      renderLine: (line) => createElement("p", { key: line.key }, `Position ${line.key}`),
    }),
  );

describe("Textzeile im Positionseditor (#1210)", () => {
  it("steht als Feld nach ihrer Position und vor der Zwischensumme", () => {
    const html = seite([zeile(1, { textAfter: "Termin nach Absprache", subtotalAfter: true }), zeile(2)]);
    const stellen = ["Position 1</p>", 'aria-label="Textzeile nach Position 1"', "Termin nach Absprache</textarea>", ">Zwischensumme<", "Position 2</p>"];
    const gefunden = stellen.map((stelle) => html.indexOf(stelle));
    expect(gefunden).not.toContain(-1);
    expect(gefunden).toEqual([...gefunden].sort((a, b) => a - b));
    expect(html).toContain('aria-label="Textzeile nach Position 1 entfernen"');
  });

  it("zeigt ein neues, noch leeres Feld, ohne Textzeile keines", () => {
    expect(seite([zeile(1, { textAfter: "" })])).toContain('aria-label="Textzeile nach Position 1"');
    expect(seite([zeile(1)])).not.toContain("Textzeile");
  });

  it("trägt ihren Namen sichtbar über dem Feld, damit sie nicht wie eine zweite Beschreibung aussieht", () => {
    expect(seite([zeile(1, { textAfter: "Text" })])).toMatch(/<label[^>]*>Textzeile<\/label>/);
  });

  it("rückt an einer Alternative ein wie die Alternative, an der Hauptposition nicht", () => {
    expect(seite([zeile(1, { textAfter: "Text", kind: "alternative" })])).toContain('class="line-row line-text-row line-alternative"');
    expect(seite([zeile(1, { textAfter: "Text", kind: null })])).toContain('class="line-row line-text-row"');
  });
});
