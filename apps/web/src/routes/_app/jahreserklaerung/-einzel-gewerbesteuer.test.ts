import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EinzelGewerbesteuer } from "./-einzel-gewerbesteuer.tsx";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock("../../../server/functions/annual.ts", () => ({ saveEinzelGewerbesteuerFn: vi.fn() }));

/* Karte „Gewerbesteuer“ im gewerblichen Einzelunternehmen (#3638) */

type Daten = Parameters<typeof EinzelGewerbesteuer>[0]["daten"];

const leer: Daten = { mehrereBetriebe: false, angaben: null, gespeichert: false, steuer: null, anlageG: null };
const angaben = { hebesatz: 400, verlustvortrag: 0, kuerzungen: 0, messbetragBescheid: 120_000, gewstBescheid: null };
const steuer: NonNullable<Daten["steuer"]> = {
  gewinn: 5_850_000,
  hinzurechnungen: [],
  hinzurechnung: 0,
  kuerzungen: 0,
  ertragVorVerlust: 5_850_000,
  verlustabzug: 0,
  gewerbeertrag: 3_400_000,
  freibetrag: 2_450_000,
  messbetrag: 119_000,
  gewst: 476_000,
  verlustvortrag: 0,
  erklaerungsgruende: ["gewerbeertrag"],
};
const html = (daten: Partial<Daten>, gewinnermittlung: "euer" | "bilanz" = "euer") =>
  renderToStaticMarkup(createElement(EinzelGewerbesteuer, { year: 2025, gewinnermittlung, daten: { ...leer, ...daten } as Daten })).replaceAll("\u00a0", " ");

describe("Gewerbesteuer im Einzelunternehmen", () => {
  it("fragt ohne Angaben nur nach ihnen", () => {
    const markup = html({});
    expect(markup).toContain("Hebesatz der Gemeinde (%)");
    expect(markup).toContain("Steuermessbetrag laut Bescheid");
    expect(markup).not.toContain("<table");
  });

  it("zeigt Werteblatt, Erklärungspflicht und die gespeicherten Werte laut Bescheid", () => {
    const markup = html({ angaben, gespeichert: true, steuer });
    expect(markup).toContain("Gewinn laut Anlage EÜR");
    expect(markup).toMatch(/Gewerbesteuer \(Hebesatz 400 %\).*?4\.760,00/s);
    expect(markup).toContain("Die Gewerbesteuererklärung ist abzugeben");
    expect(markup).toContain('value="1.200,00"');
    expect(markup).not.toContain("Gesellschafter");
    expect(markup).not.toContain("Sonderergebnis");
  });

  it("nennt mit Bilanz den steuerlichen Gewinn und die Salden", () => {
    const markup = html({ angaben, gespeichert: true, steuer }, "bilanz");
    expect(markup).toContain("Steuerlicher Gewinn laut Bilanz");
    expect(markup).toContain("aus den Salden der Konten");
    expect(markup).not.toContain("EÜR");
  });

  it("sagt bei einem Vorschlag, woher er kommt", () => {
    const markup = html({ angaben, steuer });
    expect(markup).toContain("Vorschlag aus 2024");
    expect(markup).toContain("laut Vorschlag. Prüfe den Gewerbeverlust zum 31.12.2024");
  });

  it("erklärt bei mehreren Betrieben, warum nichts gerechnet ist", () => {
    const markup = html({ mehrereBetriebe: true });
    expect(markup).toContain("Bei mehreren Betrieben rechnet Haben die Gewerbesteuer nicht");
    expect(markup).not.toContain("<form");
  });
});
