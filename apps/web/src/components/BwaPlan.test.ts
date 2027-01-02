import { BWA_PLAN_ERKLAERUNG } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BwaBericht, BwaZeileWerte } from "../server/modules/auswertungen/index.ts";
import { BwaPlanHerkunft } from "./BwaPlanHerkunft.tsx";
import { BwaTabelle } from "./BwaTabelle.tsx";

vi.mock("@tanstack/react-router", () => ({ Link: "a", useNavigate: () => () => undefined }));

/* Anzeige der BWA im Vergleich mit dem Plan (#1611). Alle Beträge sind erfunden. */

const MAERZ = { von: "2026-03-01", bis: "2026-03-31" };
const KUMULIERT = { von: "2026-01-01", bis: "2026-03-31" };
const zeile = (key: string, vergleich: number | null, plan: NonNullable<BwaZeileWerte["plan"]>) => ({
  ...{ key, label: key, art: "zeile", betrag: 20_000, kumuliert: 60_000, vergleich, vergleichKumuliert: vergleich && vergleich * 3 },
  ...{ abweichung: vergleich === null ? null : { betrag: 20_000 - vergleich, prozent: 10_000 }, anteil: null, anteilKumuliert: null, plan },
});

const tabelle = (zeilen: ReturnType<typeof zeile>[], art: Partial<BwaBericht> = {}) => {
  const bericht = {
    kapitalgesellschaft: false,
    zeitraum: MAERZ,
    kumuliert: KUMULIERT,
    vergleichArt: "plan",
    vergleich: MAERZ,
    vergleichKumuliert: KUMULIERT,
    zeilen,
    ...art,
  };
  return renderToStaticMarkup(
    createElement(BwaTabelle, {
      ...{ bericht: bericht as unknown as BwaBericht, zeitraum: MAERZ, offen: undefined, leer: false, titel: "BWA", aufklappbar: [], children: null },
    }),
  );
};

describe("BwaTabelle mit Plan", () => {
  it("erklärt je Form als Satz, wann über Plan besser ist, ohne Plan nicht", () => {
    expect(tabelle([])).toContain(BWA_PLAN_ERKLAERUNG.form43);
    expect(tabelle([], { kapitalgesellschaft: true })).toContain(BWA_PLAN_ERKLAERUNG.form01);
    expect(tabelle([], { vergleichArt: "vorjahr" })).not.toContain("Über Plan");
  });

  it("ohne den Satz zum Plan, wenn der gewählte Vergleich mit dem Plan entfällt", () => {
    for (const kapitalgesellschaft of [false, true])
      expect(tabelle([], { kapitalgesellschaft, vergleich: null, vergleichKumuliert: null })).not.toContain("Über Plan");
  });

  it("„Im Plan“ bleibt neutral, weder besser noch schlechter", () => {
    const html = tabelle([zeile("raum", 10_000, { richtung: { text: "Im Plan", bewertung: null }, offen: 70_000 })]);
    expect(html).toMatch(/class="status status-neutral".*Im Plan/);
  });

  it("Spalten, Richtung mit Wort und Ton ohne Bewertungstext, „–“ für nicht Geplantes", () => {
    const html = tabelle([
      zeile("raum", 10_000, { richtung: { text: "Über Plan", bewertung: "schlechter" }, offen: 70_000 }),
      zeile("erloese", 10_000, { richtung: { text: "Über Plan", bewertung: "besser" }, offen: 70_000 }),
      zeile("vorsteuer", null, { richtung: null, offen: null }),
    ]);
    const koepfe = [...html.matchAll(/<th scope="col"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(koepfe).toEqual([
      ...["Position", "Mär 2026", "Anteil", "Plan Mär 2026", "Abweichung", "in %", "Zum Plan"],
      ...["Kumuliert Jan–Mär 2026", "Plan kumuliert Jan–Mär 2026", "Noch offen im Jahr"],
    ]);
    const [raum, erloese, vorsteuer] = html.split("<tbody>")[1]!.split("</tr>");
    expect(raum).toMatch(/status-warn.*Über Plan/);
    expect(raum).not.toContain("status-detail");
    expect(raum).not.toContain("Ergebnis schlechter");
    expect(erloese).toMatch(/status-ok.*Über Plan/);
    expect(erloese).not.toContain("status-detail");
    expect(erloese).not.toContain("Ergebnis besser");
    // Anteil, Plan, Abweichung, %, Richtung, Plan kumuliert und noch offen
    expect(vorsteuer!.match(/>–</g)).toHaveLength(7);
  });
});

describe("BwaPlanHerkunft", () => {
  const herkunft = (teile: Parameters<typeof BwaPlanHerkunft>[0]["teile"], geplant = true) =>
    renderToStaticMarkup(createElement(BwaPlanHerkunft, { teile, geplant }));

  it("nennt je Bestandteil Herkunft und Bezeichnung und darunter die Summe", () => {
    const html = herkunft([
      { herkunft: "Dauerbelege", bezeichnung: "Büromiete", betrag: 50_000 },
      { herkunft: "Von Hand", bezeichnung: "", betrag: 10_000 },
    ]);
    expect(html).toContain("Büromiete");
    expect(html).toMatch(/Plan der Zeile.*600,00/);
  });

  it("unterscheidet nichts geplant und nicht planbar", () => {
    expect(herkunft([])).toContain("nichts geplant");
    expect(herkunft([], false)).toContain("lässt sich nicht planen");
  });
});
