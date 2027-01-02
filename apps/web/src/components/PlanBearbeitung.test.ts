import type { PlanZeile } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PlanBearbeitung, monatsEingabe, type PlanBearbeitungsAktionen } from "./PlanBearbeitung.tsx";

const zeile = (teil: Partial<PlanZeile> & Pick<PlanZeile, "kostenart">): PlanZeile => ({
  herkunft: "vorjahr",
  herkunftId: null,
  bezeichnung: "",
  basis: [10_000, 20_000],
  betraege: [10_000, 20_000],
  ausgenommen: null,
  ...teil,
});

const aktionen = (): PlanBearbeitungsAktionen => ({
  version: 3,
  regler: 500,
  reglerJeKostenart: { versicherungen: 250 },
  onMonat: vi.fn(),
  onRegler: vi.fn(),
});

function bearbeitungHtml(zeilen: PlanZeile[]): string {
  return renderToStaticMarkup(
    createElement(PlanBearbeitung, {
      form: "form43",
      zeilen,
      monate: ["2027-01-01", "2027-02-01"],
      zeile: {
        key: "steuernVersicherungenBeitraege",
        label: "Steuern, Versicherungen, Beiträge",
        art: "zeile",
        jahr: 50_000,
        monate: [30_000, 10_000],
        herkuenfte: ["vorjahr", "hand"],
      },
      aktionen: aktionen(),
      busy: false,
    }),
  );
}

describe("Monatswerte und Regler je Kostenart (#1611, PR 6)", () => {
  it("unterscheidet leer von einer echten 0 und meldet ungültige Beträge", () => {
    expect(monatsEingabe("")).toEqual({ betrag: null, fehler: null });
    expect(monatsEingabe("   ")).toEqual({ betrag: null, fehler: null });
    expect(monatsEingabe("0")).toEqual({ betrag: 0, fehler: null });
    expect(monatsEingabe("12,34")).toEqual({ betrag: 1_234, fehler: null });
    expect(monatsEingabe("keine Zahl").fehler).toMatch(/Betrag/);
  });

  it("zeigt je enthaltener Kostenart einen eigenen Regler und die geltenden Monatswerte inklusive Hand-0", () => {
    const zeilen = [
      zeile({ kostenart: "betrieblicheSteuern", basis: [10_000, 10_000], betraege: [10_000, 10_000] }),
      zeile({ kostenart: "versicherungen", basis: [20_000, 20_000], betraege: [20_000, 20_000] }),
      zeile({ kostenart: "versicherungen", herkunft: "hand", basis: null, betraege: [null, 0] }),
    ];
    const html = renderToStaticMarkup(
      createElement(PlanBearbeitung, {
        form: "form43",
        zeilen,
        monate: ["2027-01-01", "2027-02-01"],
        zeile: {
          key: "steuernVersicherungenBeitraege",
          label: "Steuern, Versicherungen, Beiträge",
          art: "zeile",
          jahr: 50_000,
          monate: [30_000, 10_000],
          herkuenfte: ["vorjahr", "hand"],
        },
        aktionen: aktionen(),
        busy: false,
      }),
    );
    expect(html).toContain("Monatswerte bearbeiten");
    expect(html).toContain("Veränderung Betriebliche Steuern in %");
    expect(html).toContain("Veränderung Versicherungen und Beiträge in %");
    expect(html).toContain('value="5"');
    expect(html).toContain('value="2,5"');
    expect(html).toContain('aria-label="Betriebliche Steuern Januar 2027 in €"');
    expect(html).toContain('aria-label="Versicherungen und Beiträge Februar 2027 in €"');
    expect(html).toContain('value="100,00"');
    expect(html).toContain('value="0,00"');
    expect(html).toContain("Von Hand");
    expect(html).toContain("leer zurück zur Vorbelegung");
  });

  it("trägt die Beschriftung der Bearbeitungstabelle unsichtbar als zugänglichen Namen", () => {
    const html = bearbeitungHtml([zeile({ kostenart: "betrieblicheSteuern", basis: [10_000, 10_000], betraege: [10_000, 10_000] })]);
    expect(html).toContain('<caption class="visually-hidden">Monatswerte je Kostenart; leer zurück zur Vorbelegung</caption>');
  });

  it("zeigt die Monatsnamen mit Jahr in den Zeilenköpfen", () => {
    const html = bearbeitungHtml([zeile({ kostenart: "betrieblicheSteuern" })]);
    expect(html).toContain('<th scope="row">Januar 2027</th>');
    expect(html).toContain('<th scope="row">Februar 2027</th>');
  });

  it("sagt bei nur festen oder Hand-Werten, wann der gespeicherte Regler wirkt", () => {
    const html = bearbeitungHtml([
      zeile({ kostenart: "betrieblicheSteuern", basis: [10_000, 10_000], betraege: [10_000, 10_000] }),
      zeile({ kostenart: "versicherungen", herkunft: "hand", basis: null, betraege: [null, 0] }),
    ]);
    // Mit geschätzten Werten bleibt der bestehende Hinweis.
    expect(html).toContain("Gilt nur für geschätzte und übernommene Werte dieser Kostenart, nicht für feste Verträge oder Hand-Monate");
    // Ohne sie sagt der Hinweis präzis, dass der gespeicherte Regler später wirkt, statt „wirkt dort nicht“.
    expect(html).toContain(
      "Derzeit nur feste oder Hand-Werte; der gespeicherte Regler wirkt beim nächsten „Neu vorbelegen“ auf neue geschätzte oder übernommene Werte",
    );
    expect(html).not.toContain("wirkt dort nicht");
  });
});
