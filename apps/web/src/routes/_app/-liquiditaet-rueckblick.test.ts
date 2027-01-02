import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

// Seite des Rückblicks mit gemocktem Vergleich: Die Export-Links tragen die gewählte Aufnahme und das Raster (#2539)
vi.mock("../../server/functions/liquiditaet.ts", () => ({ getLiquiditaetsRueckblick: vi.fn() }));
vi.mock("../../components/LiquiditaetRueckblick.tsx", () => ({ LiquiditaetRueckblick: () => null, RueckblickLeer: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
  linkOptions: <T>(options: T) => options,
  useNavigate: () => vi.fn(),
  createFileRoute: () => (options: object) => ({
    options,
    useRouteContext: () => ({ user: { role: "inhaber" } }),
    useSearch: () => ({ aufnahme: "2026-11-16", raster: "monat" }),
    useLoaderData: () => ({
      aufnahmen: ["2026-11-16"],
      rueckblick: {
        datum: "2026-11-16",
        bis: "2027-02-14",
        bekanntBis: null,
        start: { erwartet: 1000_00, tatsaechlich: null },
        tage: [],
        zeitraeume: [],
        gruende: null,
      },
      hinweise: [],
      konten: ["Giro"],
    }),
  }),
}));

const { Route } = await import("./auswertungen_.liquiditaet_.rueckblick.tsx");

it("bietet die gewählte Aufnahme im gewählten Raster als CSV und PDF an (#2539)", () => {
  const html = renderToStaticMarkup(createElement(Route.options.component as () => ReactNode));
  expect(html).toContain('href="/api/auswertungen/liquiditaet-rueckblick/csv?aufnahme=2026-11-16&amp;raster=monat"');
  expect(html).toContain('href="/api/auswertungen/liquiditaet-rueckblick/pdf?aufnahme=2026-11-16&amp;raster=monat"');
});
