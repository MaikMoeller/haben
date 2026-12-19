import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArbeitszimmerAufstellungLink } from "./-jahr-teile.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
// Die Karten der Seite holen Server-Funktionen; hier zählt nur der eine Link
vi.mock("./-jahr-senden.tsx", () => ({ FORM_LABEL: {}, SubmitPanel: () => null }));
vi.mock("../../../server/functions/annual.ts", () => ({ saveAnnualFigures: vi.fn() }));
vi.mock("../../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));

/*
 * Der Abruf der Jahresaufstellung (#2934) an der Anlage EÜR: Er hängt an der Datenlage und nicht an der Rechtsform — Belege
 * mit Fläche gibt es auch in der GbR. Ob das Jahr ein Blatt hat, entscheidet der Server; die Anzeige fragt nicht
 * `figures.arbeitszimmer`, weil dort ein Beleg auf Ziel noch fehlt (§ 11 EStG). Siehe
 * `arbeitszimmer-aufstellung.test.ts` („Beleg erst mit der Zahlung“) für die Server-Seite.
 */

const html = (vorhanden: boolean) => renderToStaticMarkup(createElement(ArbeitszimmerAufstellungLink, { year: 2025, vorhanden }));

describe("Jahresaufstellung an der Anlage EÜR", () => {
  it("verlinkt das PDF, sobald das Jahr Aufwendungen auf dem Arbeitszimmer hat", () => {
    const markup = html(true);
    expect(markup).toContain('href="/api/jahreserklaerung/arbeitszimmer/2025"');
    expect(markup).toContain("Jahresaufstellung des Arbeitszimmers (PDF)");
    // Der Link sagt, was das Blatt nicht tut: die beiden Wege addieren
    expect(markup).toContain("addiert die beiden Wege nicht");
  });

  it("zeigt ohne Aufwendungen und ohne Pauschale nichts", () => {
    expect(html(false)).toBe("");
  });

  it("holt die Entscheidung in der Server-Funktion aus der Datenlage und nicht aus der EÜR-Zahl", () => {
    const quelle = readFileSync(new URL("../../../server/functions/annual.ts", import.meta.url), "utf8");
    // Der Beleg auf Ziel fehlt in figures.arbeitszimmer; die Seite bekommt das Tor aus der Datenlage
    expect(quelle).toContain("arbeitszimmerAufstellung: await arbeitszimmerAufstellungVorhanden(year),");
  });

  it("hängt an der Datenlage, nicht an figures.arbeitszimmer, und trägt kein Tor über die Rechtsform", () => {
    const quelle = readFileSync(new URL("./-jahr-teile.tsx", import.meta.url), "utf8");
    const block = quelle.slice(quelle.indexOf("export function ArbeitszimmerAufstellungLink"), quelle.indexOf("export function EuerSection"));
    // Der Beleg auf Ziel steht nicht in figures.arbeitszimmer; die Anzeige darf daran nicht hängen
    expect(block).not.toMatch(/figures/);
    expect(block).not.toMatch(/rechtsform|isEinzelunternehmen|gbr/i);
    // Und der Link steht in der Karte der Anlage EÜR, unter der EÜR-Liste, mit der Entscheidung des Servers
    const euer = quelle.slice(quelle.indexOf("export function EuerSection"));
    expect(euer).toContain("<EuerTabelle data={data} />");
    expect(euer).toContain("<ArbeitszimmerAufstellungLink year={data.year} vorhanden={data.arbeitszimmerAufstellung} />");
    expect(euer.indexOf("<ArbeitszimmerAufstellungLink")).toBeGreaterThan(euer.indexOf("<EuerTabelle data={data} />"));
    expect(euer.indexOf("<ArbeitszimmerAufstellungLink")).toBeLessThan(euer.indexOf('<SubmitPanel form="euer"'));
  });
});
