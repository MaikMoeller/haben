import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ForeignInvoiceCostCenters, kostenstellenText } from "./ForeignInvoiceCostCenters.tsx";
import type { KostenstellenWahlwert } from "./KostenstelleWahl.tsx";

const stelle = (id: string, dimension: "kost1" | "kost2", code: string, name: string, archivedAt: string | null = null): KostenstellenWahlwert => ({
  id,
  dimension,
  code,
  name,
  archivedAt,
});
const pv = stelle("a", "kost1", "PV_1", "Photovoltaik");
const projekt = stelle("b", "kost2", "PROJEKT", "Projekt");
const ohne = { kost1Id: null, kost2Id: null };
const html = (kostenstellen: KostenstellenWahlwert[]) =>
  renderToStaticMarkup(createElement(ForeignInvoiceCostCenters, { kostenstellen, value: ohne, onChange: () => {} }));

// #3806: KOST1 und KOST2 im Formular zum Übernehmen
describe("Abschnitt „Kostenstellen“ beim Übernehmen", () => {
  it("steht nur mit offenen Kostenstellen da", () => {
    expect(html([])).toBe("");
    expect(html([{ ...pv, archivedAt: "2026-01-01" }])).toBe("");
    expect(html([pv])).toContain('<h3 id="fremdrechnung-kostenstellen">Kostenstellen</h3>');
  });

  it("zeigt je DATEV-Feld nur dann eine Auswahl, wenn es dafür Kostenstellen gibt", () => {
    expect(html([pv])).toContain("KOST1");
    expect(html([pv])).not.toContain("KOST2");
    expect(html([pv, projekt])).toContain("KOST2");
  });

  it("mit Sphären nennt das Feld KOST1 die Pflicht", () => {
    const hinweis = "Pflicht, weil Sphären eingeschaltet sind.";
    expect(html([pv, projekt])).not.toContain(hinweis);
    expect(html([{ ...pv, sphaerenText: "Zweckbetrieb" }, projekt]).split(hinweis)).toHaveLength(2);
  });

  // DESIGN.md › Felder: Ein gemeinsamer Hinweis steht außerhalb, `describedBy` nennt ihn an jedem Feld
  it("verknüpft den Hinweis des Abschnitts mit beiden Feldern, der zur Pflicht bleibt an KOST1", () => {
    const seite = html([{ ...pv, sphaerenText: "Zweckbetrieb" }, projekt]);
    const hinweis = /<p id="([^"]+)" class="field-hint">Gelten für die ganze Rechnung/.exec(seite)?.[1];
    const felder = [...seite.matchAll(/<button[^>]*aria-describedby="([^"]*)"/g)].map((treffer) => treffer[1]!.split(" "));
    expect(hinweis).toBeDefined();
    expect(felder).toHaveLength(2);
    for (const ids of felder) expect(ids).toContain(hinweis);
    expect(felder.map((ids) => ids.length)).toEqual([2, 1]);
  });

  // Die Wahl lässt sich nach dem Übernehmen nicht ändern: Auch dass keine dabei ist, gehört in die Rückfrage
  it("nennt der Rückfrage Kennung und Name, ohne Wahl „ohne Kostenstelle“, ohne offene Kostenstellen nichts", () => {
    expect(kostenstellenText([pv, projekt], { kost1Id: "a", kost2Id: "b" })).toBe("PV_1 Photovoltaik, PROJEKT Projekt");
    expect(kostenstellenText([pv, projekt], ohne)).toBe("ohne Kostenstelle");
    expect(kostenstellenText([], ohne)).toBe("");
    expect(kostenstellenText([{ ...pv, archivedAt: "2026-01-01" }], ohne)).toBe("");
  });
});
