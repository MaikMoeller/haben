import { rueckblick, type Bewegung, type Momentaufnahme } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LiquiditaetRueckblick } from "./LiquiditaetRueckblick.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
}));

// Montag, 05.01.2026, zwei Wochen: 10.000 €, am 07.01. 6.000 € aus Rechnungen, am 12.01. 500 € Umsatzsteuer
const aufnahme: Momentaufnahme = {
  datum: "2026-01-05",
  start: 1_000_000,
  tage: [...Array(2).fill(1_000_000), ...Array(5).fill(1_600_000), ...Array(7).fill(1_550_000)],
  wochen: [
    { von: "2026-01-05", bis: "2026-01-11", quellen: { rechnung: 600_000 } },
    { von: "2026-01-12", bis: "2026-01-18", quellen: { umsatzsteuer: -50_000 } },
  ],
};
const html = (bewegungen: Bewegung[], { start = 1_000_000, bekanntBis = "2026-01-13" as string | null, rolle = "inhaber" } = {}) =>
  renderToStaticMarkup(
    createElement(LiquiditaetRueckblick, {
      rueckblick: rueckblick({ aufnahme, start: bekanntBis === null ? null : start, bewegungen, bekanntBis, raster: "woche" }),
      raster: "woche",
      rolle,
    }),
  )
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|")
    .replace(/\u00a0/g, " ");

describe("Rückblick der Liquiditätsvorschau (#2539)", () => {
  it("nennt Abweichung und Richtung in Worten und mit Vorzeichen, nicht nur mit Farbe", () => {
    const text = html([{ datum: "2026-01-08", gruppe: "rechnungen", betrag: 100_000 }]);
    expect(text).toContain("|Größte Abweichung: Rechnungen. Der Kontostand liegt dadurch 5.000,00 € niedriger als vorhergesagt.|");
    expect(text).toContain("|05.01.–11.01.|16.000,00 €|11.000,00 €|-5.000,00 €|");
    expect(text).toContain("|Rechnungen|6.000,00 €|1.000,00 €|-5.000,00 €|");
  });

  it("schreibt ein Plus vor mehr Geld als vorhergesagt und den Startstand als eigene Zeile", () => {
    const text = html([{ datum: "2026-01-08", gruppe: "rechnungen", betrag: 700_000 }], { start: 1_002_500 });
    expect(text).toContain("|Startstand|Stand vor der Aufnahme nachträglich geändert|10.000,00 €|10.025,00 €|+25,00 €|");
    expect(text).toContain("|Rechnungen|6.000,00 €|7.000,00 €|+1.000,00 €|");
    expect(text).toContain("1.000,00 € höher als vorhergesagt");
  });

  it("kennzeichnet die angefangene Woche mit ihrem Stichtag und nennt sie nicht als Grund", () => {
    const text = html([{ datum: "2026-01-13", gruppe: "offen", betrag: -1_000 }]);
    expect(text).toContain("|12.01.–18.01.|Stand 13.01.|15.500,00 €|9.990,00 €|-5.510,00 €|");
    expect(text).not.toContain("Noch nicht zugeordnet");
  });

  it("nennt den Stichtag der Gründe und sagt, dass die Kennzahlen weiter reichen", () => {
    const text = html([{ datum: "2026-01-08", gruppe: "rechnungen", betrag: 100_000 }]);
    expect(text).toContain("|Woher die Abweichung bis 11.01.2026 kommt|");
    expect(text).toContain("die Kennzahlen oben reichen bis 13.01.2026");
    expect(html([], { bekanntBis: "2026-01-11" })).not.toContain("die Kennzahlen oben");
  });

  it("klappt noch nicht bekannte Wochen ein, solange es bekannte gibt", () => {
    const text = html([], { bekanntBis: "2026-01-11" });
    expect(text).toContain("|weitere Woche zeigen|");
    expect(text).not.toContain("noch nicht bekannt");
  });

  it("zeigt ohne bekannten Stand die Vorhersage und „noch nicht bekannt“, ohne Kurve und Gründe", () => {
    const text = html([], { bekanntBis: null });
    expect(text).toContain("|05.01.–11.01.|16.000,00 €|noch nicht bekannt|–|");
    expect(text).not.toContain("Woher die Abweichung");
    expect(text).not.toContain("Kontostand je Tag");
  });

  it("sagt es, wenn alles kam wie vorhergesagt", () => {
    expect(html([{ datum: "2026-01-07", gruppe: "rechnungen", betrag: 600_000 }])).toContain("Es kam alles wie vorhergesagt.");
  });

  it("verlinkt offene Umsätze für den Inhaber auf die Bank, für die Steuerberatung nicht", () => {
    const offen: Bewegung[] = [{ datum: "2026-01-08", gruppe: "offen", betrag: 100_000 }];
    expect(html(offen)).toContain("|Zur Bank|");
    expect(html(offen, { rolle: "steuerberatung" })).not.toContain("Zur Bank");
  });
});
