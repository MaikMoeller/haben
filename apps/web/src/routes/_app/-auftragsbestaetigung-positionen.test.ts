import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyLine, type LineState, parseLine } from "../../lib/editor-lines.ts";

// Die Kundenauswahl steht in einer anderen Karte und zöge die Serverfunktionen nach
vi.mock("../../components/ContactCombobox.tsx", () => ({ ContactCombobox: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({ children }: { children?: unknown }) => createElement("span", null, children as never),
}));
// Ziehen und Ablegen (dnd-kit) läuft nicht im Rendern ohne DOM
vi.mock("../../components/LineRows.tsx", () => ({
  LineRows: ({ lines, renderLine }: { lines: LineState[]; renderLine: (line: LineState, index: number, griff: null) => unknown }) =>
    lines.map((line, index) => renderLine(line, index, null)),
}));

import { ConfirmationLines } from "./auftragsbestaetigungen/-bestaetigung-karten.tsx";

type Props = Parameters<typeof ConfirmationLines>[0];

const position: LineState = { ...emptyLine("Stk.", 1900), description: "Funkmelder mit Montage", unitPrice: "40,00" };

function karte(line: LineState): string {
  const form = { lines: [line], setLines: () => {}, parsed: [parseLine(line)], special: false, priceMode: "netto", allContacts: [], contactId: "" };
  const direct = { units: [], articles: [], textBlocks: [] };
  return renderToStaticMarkup(
    createElement(ConfirmationLines, {
      form: { ...form, check: { error: () => null }, intro: "", note: "" } as unknown as Props["form"],
      direct: direct as unknown as Props["direct"],
    }),
  );
}

describe("Positionen der direkten Auftragsbestätigung (#3620)", () => {
  it("zeigt den Arbeitsanteil, den der Artikel mitbringt", () => {
    const html = karte({ ...position, arbeitskosten: true, arbeitsanteil: "24,00" });
    expect(html).toContain("§ 35a EStG");
    expect(html).toContain('value="24,00"');
  });

  it("bleibt ohne gekennzeichnete Position ohne die Auswahl", () => {
    expect(karte(position)).not.toContain("§ 35a EStG");
  });
});
