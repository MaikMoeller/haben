import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Notice } from "../lib/use-action.ts";

const reveal = vi.hoisted(() => vi.fn(() => ({ current: null })));
vi.mock("../lib/use-page-head.ts", () => ({ useRevealWhen: reveal }));
const { NoticeBanner } = await import("./NoticeBanner.tsx");

describe("Meldung einer Aktion", () => {
  it("rollt ins Bild, außer sie ist ruhig: Dann ist das Ergebnis schon an der Zeile zu sehen (#1631)", () => {
    const zeige = (notice: Notice) => renderToStaticMarkup(createElement(NoticeBanner, { notice }));
    const laut: Notice = { tone: "ok", text: "Gebucht." };
    expect(zeige(laut)).toContain("Gebucht.");
    expect(reveal).toHaveBeenLastCalledWith(laut);
    expect(zeige({ ...laut, ruhig: true })).toContain('role="status"');
    expect(reveal).toHaveBeenLastCalledWith(null);
  });
});
