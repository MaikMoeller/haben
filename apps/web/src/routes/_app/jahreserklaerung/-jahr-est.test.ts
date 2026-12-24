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

type Gewst = NonNullable<Parameters<typeof EstSection>[0]["gewst"]>;

const anzeigen = (
  gewinnermittlung: "euer" | "bilanz",
  uebergang = 0,
  gewinn = 110001,
  anlageG: Gewst["anlageG"] = null,
  mehrereBetriebe = false,
  gespeichert = true,
) =>
  renderToStaticMarkup(
    createElement(EstSection, {
      year: 2027,
      laufend: false,
      gewst: { mehrereBetriebe, angaben: null, gespeichert, steuer: null, anlageG } as Gewst,
      est: { einkunftsart: "gewerbe", taetigkeit: "Musterbetrieb", gewinn, gewinnermittlung, uebergang, betriebe: null, issues: [] },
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
  // Anlage G fragt nach dem festgesetzten Messbetrag und der tatsächlich zu zahlenden Gewerbesteuer (§ 35 Abs. 1 EStG)
  it("nennt für Anlage G Messbetrag und Gewerbesteuer mit ihrer Herkunft (#3638)", () => {
    const html = anzeigen("euer", 0, 110001, {
      messbetrag: { betrag: 119_000, laut: "bescheid" },
      gewst: { betrag: 476_000, laut: "rechnung" },
    });
    expect(html).toMatch(/Gewerbesteuer-Messbetrag laut Bescheid.*?1\.190,00/s);
    expect(html).toMatch(/Tatsächlich zu zahlende Gewerbesteuer laut Rechnung von Haben.*?4\.760,00/s);
    const umgekehrt = anzeigen("euer", 0, 110001, { messbetrag: { betrag: 119_000, laut: "rechnung" }, gewst: { betrag: 0, laut: "bescheid" } });
    expect(umgekehrt).toMatch(/Gewerbesteuer-Messbetrag laut Rechnung von Haben.*?1\.190,00/s);
    expect(umgekehrt).toMatch(/Tatsächlich zu zahlende Gewerbesteuer laut Bescheid.*?0,00/s);
    expect(html).toContain("Haben liefert für Anlage G den Gewinn, den Messbetrag und die Gewerbesteuer");
    expect(html).toContain("trag sie oben unter Gewerbesteuer ein");
    // Bei mehreren Betrieben gibt es die Felder dafür nicht
    expect(anzeigen("euer", 0, 110001, null, true)).toContain("Maßgebend sind die Bescheide. In Mein ELSTER trägst");
    const ohne = anzeigen("euer");
    expect(ohne).not.toContain("Gewerbesteuer-Messbetrag laut");
    expect(ohne).toContain("Haben liefert nur den Gewinn für Anlage G");
    // Hebesatz und Gewerbeverlust aus dem Vorjahr hat noch niemand geprüft
    const werte = { messbetrag: { betrag: 119_000, laut: "rechnung" as const }, gewst: { betrag: 476_000, laut: "rechnung" as const } };
    const vorschlag = anzeigen("euer", 0, 110001, werte, false, false);
    expect(vorschlag).toContain("Gewerbesteuer-Messbetrag laut Vorschlag");
    expect(vorschlag).toContain("Tatsächlich zu zahlende Gewerbesteuer laut Vorschlag");
  });
  // Ohne seinen Namen läse sich der Betrag unter „Einkommensteuer“ als Steuer, und die rechnet Haben nicht (#2739)
  it("nennt den Betrag unter der Überschrift Gewinn und behauptet keinen Stand", () => {
    const html = anzeigen("euer");
    expect(html).toContain('aria-label="Für die Einkommensteuer"');
    expect(html).toMatch(/<span>Gewinn:<\/span> <span class="amount">1\.100,01/);
    expect(html).toContain("Gewinn laut EÜR");
    expect(html).not.toContain("Offen<");
  });
});
