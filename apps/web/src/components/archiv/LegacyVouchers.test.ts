import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/functions/dateistand.ts", () => ({ confirmLegacyWithoutFile: vi.fn(), revokeLegacyConfirmation: vi.fn() }));
vi.mock("../../server/functions/papierkram.ts", () => ({ uploadPapierkramOriginal: vi.fn() }));
vi.mock("@tanstack/react-router", () => {
  const location = { pathname: "/archiv", search: {}, state: { __TSR_key: "archiv" } };
  const state = { location, resolvedLocation: location };
  return {
    Link: ({ children, to, className }: { children: ReactNode; to: string; className?: string }) => createElement("a", { href: to, className }, children),
    useNavigate: () => () => Promise.resolve(),
    useRouter: () => ({ history: { location } }),
    useRouterState: ({ select }: { select: (wert: typeof state) => unknown }) => select(state),
  };
});

import { LegacyVouchers } from "./LegacyVouchers.tsx";

type Row = Parameters<typeof LegacyVouchers>[0]["rows"][number];

const zeile = (overrides: Partial<Row>): Row => ({
  treffer: 2,
  id: "v-1",
  source: "lexoffice",
  type: "purchaseinvoice",
  direction: "ausgabe",
  number: "RE-2705",
  date: "2026-03-10",
  status: "paid",
  contactName: "Muster GmbH",
  net: 8000,
  tax: 1520,
  gross: 9520,
  files: 1,
  fileStatus: "vollstaendig",
  accountingTypeUnclear: false,
  ...overrides,
});

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Archiv-Belegliste: stornierte Belege (#2705)", () => {
  const original = zeile({ id: "v-orig", status: "voided", net: 10_000, tax: 1900, gross: 11_900 });
  const korrektur = zeile({ id: "v-korr", date: "2026-03-12", status: "paid", net: 8000, tax: 1520, gross: 9520 });
  const einnahme = zeile({
    id: "v-ein",
    type: "invoice",
    direction: "einnahme",
    number: "2026-001",
    status: "paid",
    net: 20_000,
    tax: 3800,
    gross: 23_800,
  });
  const einnahmeStorno = zeile({
    id: "v-ein-storno",
    type: "invoice",
    direction: "einnahme",
    number: "2026-001",
    status: "voided",
    net: 4000,
    tax: 760,
    gross: 4760,
  });

  it("markiert stornierte Belege in der Zeile als „Storniert“ und zählt sie in der Gesamtsumme nicht mit", () => {
    const html = renderToStaticMarkup(
      createElement(LegacyVouchers, {
        year: 2026,
        years: [2026],
        gesamt: 4,
        rows: [original, korrektur, einnahme, einnahmeStorno],
        search: { ansicht: "belege", jahr: 2026 },
      }),
    );

    // Genau zwei Zeilen tragen die ruhige Danger-Markierung „Storniert“
    expect(html.match(/class="status status-danger status-inline"[^>]*>.*?Storniert/g)).toHaveLength(2);
    // Summenzeile zeigt alle 4 sichtbaren Zeilen, summiert aber nur die nicht stornierten (200 € Einnahmen, 80 € Ausgaben)
    const plain = text(html);
    expect(plain).toContain("4 Belege");
    expect(plain).toContain("Einnahmen netto 200,00 €");
    expect(plain).toContain("Ausgaben netto 80,00 €");
  });

  it("rechnet die Summenzeile bei gefilterter Richtung (Ausgaben) ebenfalls ohne stornierte Belege", () => {
    const html = renderToStaticMarkup(
      createElement(LegacyVouchers, {
        year: 2026,
        years: [2026],
        gesamt: 2,
        rows: [original, korrektur],
        search: { ansicht: "belege", jahr: 2026, richtung: "ausgabe" },
      }),
    );

    const plain = text(html);
    expect(plain).toContain("2 Belege 80,00 € 95,20 €");
  });

  it("zeigt bei storniertem Beleg mit unklarem Buchungskonto beide Markierungen in derselben Zeile", () => {
    const html = renderToStaticMarkup(
      createElement(LegacyVouchers, {
        year: 2026,
        years: [2026],
        gesamt: 1,
        rows: [zeile({ id: "v-both", status: "voided", accountingTypeUnclear: true, treffer: 1 })],
        search: { ansicht: "belege", jahr: 2026 },
      }),
    );

    expect(html.match(/class="legacy-flag"/g)).toHaveLength(1);
    expect(html).toContain("Storniert");
    expect(html).toContain("Buchungskonto nicht erkannt");
  });
});
