import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/kostenstellen.ts", () => ({
  archiveCostCenterFn: vi.fn(),
  createCostCenterFn: vi.fn(),
  renameCostCenterFn: vi.fn(),
}));
vi.mock("../server/functions/company.ts", () => ({ saveSphaeren: vi.fn() }));

import { CostCentersCard } from "./CostCentersCard.tsx";

describe("Kostenstellen in den Einstellungen (#2521)", () => {
  it("verwendet im Feld für die DATEV-Dimension standardmäßig KOST1", () => {
    const form = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [] }));
    expect(form).toContain('role="combobox"');
    expect(form).toContain(">KOST1<");
  });

  it("zeigt gleiche Kennungen in beiden Dimensionen mit eindeutig benannten Aktionen", () => {
    const gleicheKennung = { code: "001", sphaere: null, archivedAt: null };
    const costCenters = [
      { ...gleicheKennung, id: "projekt", name: "Projekt", dimension: "kost1" },
      { ...gleicheKennung, id: "standort", name: "Standort", dimension: "kost2" },
    ] as const;
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [...costCenters] }));
    expect(card).toContain("KOST1 · 001");
    expect(card).toContain("KOST2 · 001");
    expect(card).toContain('aria-label="Kostenstelle KOST1 001 archivieren"');
    expect(card).toContain('aria-label="Kostenstelle KOST2 001 archivieren"');
  });
});

describe("Sphären an KOST1 (#497)", () => {
  const zweckbetrieb = { id: "sport", dimension: "kost1", code: "31", name: "Sportbetrieb", sphaere: "zweckbetrieb", archivedAt: null } as const;

  it("bietet den Schalter nur einer GmbH oder UG an", () => {
    expect(renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [] }))).not.toContain("Sphären erfassen");
    const gesellschaft = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [], gesellschaft: true }));
    expect(gesellschaft).toContain("Sphären erfassen (steuerbegünstigte Körperschaft)");
    expect(gesellschaft).not.toContain(">Keine Sphäre<");
  });

  it("fragt mit eingeschalteten Sphären nach der Sphäre einer neuen KOST1-Kostenstelle", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [], gesellschaft: true, sphaeren: true }));
    expect(card).toContain(">Keine Sphäre<");
    expect(card).toContain("Wähle den Sammelposten ausdrücklich aus.");
    expect(card).toContain("die Kennung und die Sphäre bleiben nach dem Anlegen fest");
  });

  it("blendet gespeicherte Sphären nach dem Ausschalten aus", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [zweckbetrieb], gesellschaft: true, sphaeren: false }));
    expect(card).toContain("KOST1 · 31");
    expect(card).not.toContain(">Zweckbetrieb<");
  });

  it("zeigt die Sphäre an der Kostenstelle", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [zweckbetrieb], gesellschaft: true, sphaeren: true }));
    expect(card).toContain("KOST1 · 31");
    expect(card).toContain(">Zweckbetrieb<");
  });
});
