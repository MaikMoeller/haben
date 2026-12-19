import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthKarte } from "../components/AuthKarte.tsx";
import { NavSchriftzug } from "../components/Schriftzug.tsx";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as produkt from "./produktname.ts";
import { tabTitel } from "./tab-titel.ts";

it("keine Route trägt Haben selbst in den Tab-Titel ein", () => {
  const routes = fileURLToPath(new URL("../routes/", import.meta.url));
  const treffer = readdirSync(routes, { recursive: true, encoding: "utf8" }).filter((pfad) => {
    if (!/\.tsx?$/.test(pfad)) return false;
    const code = readFileSync(join(routes, pfad), "utf8");
    // Andere Objekte mit title (z. B. Aufgaben in der Übersicht) sind keine Tab-Titel.
    const meta = code.matchAll(/\bmeta\s*:\s*\[([^\]]*)\]/g);
    return Array.from(meta).some(([, block]) => {
      const titel = block!.match(/\btitle\s*:\s*([^\n]+)/)?.[1];
      return titel !== undefined && (!titel.startsWith("tabTitel(") || /["'`]Haben["'`]|·\s*Haben\b/.test(titel));
    });
  });
  expect(treffer).toEqual([]);
});

it("behält Grundtitel und Titel aus geladenen Daten bei", () => {
  expect(tabTitel()).toBe("Haben");
  expect(tabTitel("Rechnung R-123 · Archiv")).toBe("Rechnung R-123 · Archiv · Haben");
});

it("ein anderer Produktname gilt für Titel, Navigation und Zugangsseiten", () => {
  const name = vi.spyOn(produkt, "produktname").mockReturnValue("Studio Nord");
  try {
    expect(tabTitel()).toBe("Studio Nord");
    expect(tabTitel("Übersicht")).toBe("Übersicht · Studio Nord");
    const nav = renderToStaticMarkup(createElement(NavSchriftzug, null, "Musterfirma"));
    const karte = { titel: "Anmelden", children: null };
    const zugang = renderToStaticMarkup(createElement(AuthKarte, karte));
    expect(nav).toContain("Studio Nord");
    expect(nav).toContain("Musterfirma");
    expect(zugang).toContain("Studio Nord");
  } finally {
    name.mockRestore();
  }
});
