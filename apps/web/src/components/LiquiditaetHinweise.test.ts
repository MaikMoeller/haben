import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LiquiditaetHinweise } from "./LiquiditaetHinweise.tsx";
import type { Kontostaende } from "../server/modules/liquiditaet/index.ts";

/*
 * Hinweiskasten der Liquiditätsvorschau: Er nennt die Sätze aus dem Kern (hinweisTexte), die auch der Export nennt (#2539),
 * und verlinkt bei offenen Umsätzen zur Bank über alle Konten.
 */

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: unknown }) =>
    createElement("a", { href: to, "data-search": JSON.stringify(search ?? null) }, children),
}));

const konten = (extra: Partial<Kontostaende["konten"][number]> = {}): Kontostaende => ({
  konten: [
    {
      id: "k1",
      name: "Giro",
      zweck: "geschaeft",
      stand: null,
      datum: null,
      bankstand: null,
      alt: false,
      seit: null,
      offeneUmsaetze: 0,
      ...extra,
    },
  ],
  bestand: 0,
  bestandIds: [],
  ruecklage: 0,
  bekannt: false,
});

describe("LiquiditaetHinweise", () => {
  it("nennt die Sätze des Kerns, etwa den fehlenden Kontostand", () => {
    const html = renderToStaticMarkup(createElement(LiquiditaetHinweise, { konten: konten(), weitere: [], rolle: "inhaber" }));
    expect(html).toContain("Für Giro kennt Haben keinen Kontostand; er fehlt im Startwert.");
  });

  it("stellt die weiteren Hinweise darunter und verlinkt offene Umsätze zur Bank über alle Konten", () => {
    const html = renderToStaticMarkup(
      createElement(LiquiditaetHinweise, { konten: konten({ stand: 1000_00, offeneUmsaetze: 2 }), weitere: ["Ein Darlehen ohne Rate."], rolle: "inhaber" }),
    );
    expect(html).toContain("Ein Darlehen ohne Rate.");
    expect(html).toContain("2 Umsätze sind noch nicht zugeordnet");
    expect(html).toContain('data-search="{&quot;konto&quot;:&quot;alle&quot;}"');
  });

  it("zeigt nichts ohne Hinweise", () => {
    expect(renderToStaticMarkup(createElement(LiquiditaetHinweise, { konten: konten({ stand: 1000_00 }), weitere: [], rolle: "inhaber" }))).toBe("");
  });
});
