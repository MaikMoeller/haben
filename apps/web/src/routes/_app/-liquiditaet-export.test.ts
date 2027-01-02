import { ALLE_KUNDEN, ALLE_PLANPOSTEN, SZENARIO_TAGE_STANDARD, STANDARD_HORIZONT, liquiditaetsVorschau } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { PlanpostenStand } from "../../server/modules/liquiditaet/index.ts";

/*
 * Export-Links der Liquiditätsvorschau (#2539): Sie tragen die tatsächlich aufgelösten Seitenwerte, nicht die rohe Adresse.
 * Der Loader-Wert `ohnePlanposten` überschreibt den rohen Search-Parameter – ein alter Link auf einen gelöschten Planposten
 * (vorschau.ts: „dann fehlt nichts“) darf in keinem Export landen – und `szenario` steht mit `tage`, notfalls dem Standard,
 * in beiden Links (CSV und PDF). Die Karten rundum sind gemockt; geprüft wird nur die Verdrahtung der beiden hrefs.
 */

const KUNDE = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PLANPOSTEN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
/** Ein alter Link kann einen gelöschten Planposten nennen; der Loader löst ihn zu undefined auf */
const GELOESCHT = "22222222-2222-4222-8222-222222222222";

const kaution: PlanpostenStand = {
  id: PLANPOSTEN,
  version: 1,
  text: "Kaution",
  richtung: "aus",
  betrag: 180_000,
  ersterTermin: "2026-11-19",
  rhythmus: null,
  ende: null,
  sicherheit: "erwartet",
  abgelaufenAm: null,
  inVorschau: true,
};

const stand = vi.hoisted(() => ({ suche: {} as Record<string, unknown>, ohnePlan: undefined as string | undefined }));

vi.mock("../../server/functions/liquiditaet.ts", () => ({ getLiquiditaet: vi.fn(), getSteuerRuecklage: vi.fn() }));
vi.mock("../../components/BalanceChart.tsx", () => ({ BalanceChart: () => null }));
vi.mock("../../components/LiquiditaetHinweise.tsx", () => ({ LiquiditaetHinweise: () => null }));
vi.mock("../../components/LiquiditaetKennzahlen.tsx", () => ({ LiquiditaetKennzahlen: () => null, MindestbestandHinweis: () => null }));
vi.mock("../../components/LiquiditaetSzenario.tsx", () => ({ PlanpostenWeglassen: () => null, SzenarioHinweis: () => null, SzenarioWahl: () => null }));
vi.mock("../../components/LiquiditaetVerlauf.tsx", () => ({ LiquiditaetVerlauf: () => null }));
vi.mock("../../components/MindestbestandKarte.tsx", () => ({ MindestbestandKarte: () => null }));
vi.mock("../../components/LohnVorschauKarte.tsx", () => ({ LohnVorschauKarte: () => null }));
vi.mock("../../components/PlanpostenKarte.tsx", () => ({
  PlanpostenAbgelaufen: () => null,
  PlanpostenKarte: () => null,
  suchePlanpostenZu: (s: unknown) => s,
}));
vi.mock("../../components/ZahlungsverhaltenKarte.tsx", () => ({ ZahlungsverhaltenKarte: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
  linkOptions: <T>(options: T) => options,
  useNavigate: () => vi.fn(),
  createFileRoute: () => (options: object) => ({
    options,
    useRouteContext: () => ({ user: { role: "inhaber" } }),
    useSearch: () => stand.suche,
    useLoaderData: () => ({
      vorschau: liquiditaetsVorschau({ heute: "2026-12-01", horizont: STANDARD_HORIZONT, start: 0, posten: [] }),
      szenario: null,
      kunden: [],
      konten: { konten: [], bestandIds: [], bestand: 0, ruecklage: 0, bekannt: false },
      mindestbestand: null,
      hinweise: [],
      lohn: "auto",
      zahlungsverhalten: true,
      ruecklage: undefined,
      planposten: [kaution],
      ohnePlanposten: stand.ohnePlan,
    }),
  }),
}));

const { Route } = await import("./auswertungen_.liquiditaet.tsx");

/** Rendert die Seite mit der rohen Adresse `suche` und dem vom Loader aufgelösten `ohnePlanposten` */
const seite = (suche: Record<string, unknown>, ohnePlan?: string) => {
  stand.suche = suche;
  stand.ohnePlan = ohnePlan;
  return renderToStaticMarkup(createElement(Route.options.component as () => ReactNode));
};

/** Die hrefs der beiden Export-Links (CSV und PDF), HTML-entkodiert */
const exportLinks = (html: string) => {
  const href = (text: "CSV" | "PDF") => {
    const tag = new RegExp(`<a[^>]*>\\s*${text}\\s*</a>`).exec(html)?.[0] ?? "";
    return /href="([^"]*)"/.exec(tag)?.[1]?.replaceAll("&amp;", "&");
  };
  return { CSV: href("CSV"), PDF: href("PDF") };
};

it("lässt einen gelöschten Planposten aus der Adresse in keinem Export-Link (#2539)", () => {
  // Roher Parameter gesetzt, Loader löst zu undefined auf: Der Override muss den rohen Wert aus beiden hrefs fernhalten
  expect(exportLinks(seite({ ohnePlanposten: GELOESCHT }))).toEqual({
    CSV: `/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}`,
    PDF: `/api/auswertungen/liquiditaet/pdf?horizont=${STANDARD_HORIZONT}`,
  });
});

it("trägt den aufgelösten Planposten, eine ID oder alle, in beide Export-Links (#2539)", () => {
  for (const ohnePlan of [PLANPOSTEN, ALLE_PLANPOSTEN]) {
    expect(exportLinks(seite({ ohnePlanposten: ohnePlan }, ohnePlan))).toEqual({
      CSV: `/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}&ohnePlanposten=${ohnePlan}`,
      PDF: `/api/auswertungen/liquiditaet/pdf?horizont=${STANDARD_HORIZONT}&ohnePlanposten=${ohnePlan}`,
    });
  }
});

it("trägt das Szenario mit den gewählten Tagen in beide Export-Links (#2539)", () => {
  expect(exportLinks(seite({ szenario: KUNDE, tage: 21 }))).toEqual({
    CSV: `/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}&szenario=${KUNDE}&tage=21`,
    PDF: `/api/auswertungen/liquiditaet/pdf?horizont=${STANDARD_HORIZONT}&szenario=${KUNDE}&tage=21`,
  });
});

it("trägt beim Szenario ohne Tage-Angabe den Standard in beide Export-Links (#2539)", () => {
  expect(exportLinks(seite({ szenario: ALLE_KUNDEN }))).toEqual({
    CSV: `/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}&szenario=alle&tage=${SZENARIO_TAGE_STANDARD}`,
    PDF: `/api/auswertungen/liquiditaet/pdf?horizont=${STANDARD_HORIZONT}&szenario=alle&tage=${SZENARIO_TAGE_STANDARD}`,
  });
});
