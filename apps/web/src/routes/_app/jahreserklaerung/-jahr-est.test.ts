import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EstSection } from "./-jahr-est.tsx";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("../../../server/functions/annual.ts", () => ({ getMeinElsterWerte: vi.fn() }));
// -jahr-teile.tsx bucht die AfA am Fehler der Anlage EÜR (#2884); die Server-Funktion bräuchte sonst die Umgebung
vi.mock("../../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));
vi.mock("./-jahr-senden.tsx", () => ({ FORM_LABEL: {}, SubmitPanel: () => null }));

const anzeigen = (gewinnermittlung: "euer" | "bilanz", uebergang = 0, gewinn = 110001) =>
  renderToStaticMarkup(
    createElement(EstSection, {
      year: 2027,
      est: { einkunftsart: "gewerbe", taetigkeit: "Musterbetrieb", gewinn, gewinnermittlung, uebergang, issues: [] },
    }),
  );

describe("Einkommensteuer beim Bilanzwechsel (#418)", () => {
  it("nennt im EÜR-Jahr weiterhin die Anlage EÜR", () => {
    const html = anzeigen("euer");
    expect(html).toContain("Gewinn laut EÜR");
    expect(html).not.toContain("Übergangsgewinn");
  });
  it("zeigt den vollen Übergangsgewinn neben dem steuerlichen Gesamtgewinn, ohne ihn zu verteilen", () => {
    const html = anzeigen("bilanz", 10001);
    expect(html).toContain("Steuerlicher Gewinn");
    expect(html).toContain("Darin enthaltener Übergangsgewinn");
    expect(html).toContain("100,01");
    expect(html).toContain("Mein ELSTER");
    expect(html).not.toContain("laut EÜR");
    expect(html).not.toContain("aus der Anlage EÜR");
  });
  it("bezeichnet einen Übergangsverlust und verrechnet ihn im Gesamtgewinn", () => {
    const html = anzeigen("bilanz", -10001, -10001);
    expect(html).toContain("Steuerlicher Verlust");
    expect(html).toContain("Darin enthaltener Übergangsverlust");
  });
  it("erfindet bei einem direkten Bilanzstart keinen Übergangsgewinn", () => {
    const html = anzeigen("bilanz");
    expect(html).toContain("Steuerlicher Gewinn");
    expect(html).not.toContain("Übergangsgewinn");
  });
});
