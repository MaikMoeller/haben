import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LiquiditaetHinweise } from "../../components/LiquiditaetHinweise.tsx";
import { TaxReturnIssues } from "../../components/jahreserklaerung/TaxReturnIssues.tsx";
import { UebersichtAufgaben } from "../../components/UebersichtAufgaben.tsx";
import { ZeitraumHinweise } from "./umsatzsteuer/-zeitraum-hinweise.tsx";
import { type PageData, SourcesTable } from "./umsatzsteuer/-zeitraum-quellen.tsx";

/*
 * Links zur Bank (#3755): Ohne Konto in der Adresse zeigt „Bank“ das Standardkonto. Hinweise auf offene Umsätze nennen
 * deshalb „alle“ oder das betroffene Konto, sonst fehlten die der anderen Konten.
 */

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: unknown }) =>
    createElement("a", { href: to, "data-search": JSON.stringify(search ?? null) }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => async () => ({}),
}));
vi.mock("../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../server/functions/finanzamt.ts", () => ({ markPostfachDocument: {} }));

/** Die Suchangaben der Links zur Bank */
const bankSuchen = (html: string) =>
  [...html.matchAll(/<a href="\/bank" data-search="([^"]*)"/g)].map((m) => JSON.parse(m[1]!.replaceAll("&quot;", '"')) as unknown);

describe("Links zur Bank", () => {
  it("führt aus „Zu erledigen“ zu allen Konten oder zum genannten", () => {
    const todo = { detail: "", action: "Zuordnen", tone: "info" as const, to: "/bank" as const };
    const geordnet = [
      { ...todo, title: "2 Umsätze zuordnen" },
      { ...todo, title: "PayPal veraltet", konto: "paypal" },
    ];
    const html = renderToStaticMarkup(createElement(UebersichtAufgaben, { geordnet, zeitraum: "2026-12" }));
    expect(bankSuchen(html)).toEqual([{ konto: "alle" }, { konto: "paypal" }]);
  });

  it("führt aus der Jahreserklärung zu allen Konten", () => {
    const issues = [{ tone: "fehler" as const, text: "Umsätze sind offen.", link: "/bank" as const }];
    expect(bankSuchen(renderToStaticMarkup(createElement(TaxReturnIssues, { issues })))).toEqual([{ konto: "alle" }]);
  });

  it("führt aus der Liquiditätsvorschau bei offenen Umsätzen zu allen Konten", () => {
    const konten = { konten: [{ name: "Muster", stand: 0, offeneUmsaetze: 2 }] } as unknown as Parameters<typeof LiquiditaetHinweise>[0]["konten"];
    const html = renderToStaticMarkup(createElement(LiquiditaetHinweise, { konten, weitere: [], rolle: "inhaber" }));
    expect(bankSuchen(html)).toEqual([{ konto: "alle" }]);
  });

  it("führt aus den Hinweisen der Voranmeldung zu allen Konten", () => {
    const data = {
      mode: "echt",
      herstellerIdConfigured: true,
      periodProblem: null,
      companyIssues: [],
      figures: { kz21: 0, kz41: 0 },
      period: { year: 2026, month: 11 },
      preflight: [{ tone: "warn", text: "Umsätze sind offen.", link: "/bank", bewegung: "abgang" }],
    } as unknown as PageData;
    expect(bankSuchen(renderToStaticMarkup(createElement(ZeitraumHinweise, { data })))).toEqual([
      { konto: "alle", bewegung: "abgang", von: "2026-11-01", bis: "2026-11-30" },
    ]);
  });

  it("führt von einer direkt gebuchten Zahlung zu ihrem Umsatz unter allen Konten", () => {
    const rows = [{ date: "2026-12-01", customer: "Muster", base: 100, tax: 19, transactionId: "t" }] as unknown as Parameters<typeof SourcesTable>[0]["rows"];
    const html = renderToStaticMarkup(createElement(SourcesTable, { id: "q", kind: "revenue", rows }));
    expect(bankSuchen(html)).toEqual([{ umsatz: "t", konto: "alle", filter: "alle" }]);
  });
});
