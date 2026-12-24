import { computeUstva } from "@haben/core";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route } from "./$zeitraum.tsx";

vi.mock("../../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../../lib/heute.ts", () => ({ useHeute: () => "2026-11-23" }));
vi.mock("@tanstack/react-router", async (original) => {
  const router = await original<typeof import("@tanstack/react-router")>();
  const { createElement } = await import("react");
  return {
    ...router,
    useNavigate: () => vi.fn(),
    useRouter: () => ({ invalidate: vi.fn() }),
    Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
  };
});
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("../../../server/functions/vat.ts", () =>
  Object.fromEntries(
    [
      "getVatPeriod",
      "getMeinElsterUstvaWerte",
      "saveVatDraft",
      "createVatCorrection",
      "submitVatReturn",
      "saveVatFrequency",
      "saveVatDauerfrist",
      "submitVatDauerfrist",
      "fileVatReturnElsewhere",
    ].map((name) => [name, vi.fn()]),
  ),
);

const zero = computeUstva({ kz81: 0, kz86: 0, kz66: 0 });
const UNKLAR = { id: "j", titel: "Abgabe", am: new Date("2026-11-20T10:00:00Z") };
const entwurf = {
  ...zero,
  id: "entwurf",
  source: "manuell",
  computed: zero,
  status: "draft",
  berichtigt: false,
  sentAt: null,
  updatedAt: new Date("2026-11-01T12:00:00Z"),
  overrideReason: "Werte aus der alten Buchhaltung übernommen",
};

/** Voranmeldung Oktober 2026 im gespeicherten Entwurf, ohne eigene Hersteller-ID: Mein ELSTER ist der Weg */
function seite({ unklar = null, dauerfristUnklar = null }: { unklar?: typeof UNKLAR | null; dauerfristUnklar?: typeof UNKLAR | null }) {
  const data = {
    period: { year: 2026, month: 10 },
    current: entwurf,
    unklar,
    returns: [],
    periods: [{ year: 2026, month: 10 }],
    frequency: { year: 2026, own: [], frequency: "monatlich", inherited: false, previousYearTax: null, suggestion: null },
    dauerfrist: {
      year: 2026,
      frequency: "monatlich",
      active: false,
      own: null,
      sent: false,
      vorschlag: null,
      submissions: [],
      unklar: dauerfristUnklar,
      termin: { datum: "2026-02-10", zeitraum: { year: 2026, month: 1 } },
    },
    mode: "eric",
    herstellerIdConfigured: false,
    companyIssues: [],
    preflight: [],
    periodProblem: null,
    kleinunternehmer: false,
    uebernommen: false,
    kz39: 0,
    figures: {
      ...zero,
      versteuerung: "ist",
      revenue: [],
      inputTax: [],
      reverseCharge: [],
      igErwerb: [],
      kleinunternehmerUmsaetze: [],
      kz48Kleinunternehmer: 0,
    },
    filings: [],
    submissions: [],
    recent: [],
    posten: [],
    dueDate: "2026-11-10",
    today: "2026-11-23",
  };
  vi.spyOn(Route, "useLoaderData").mockImplementation(() => data as unknown as ReturnType<typeof Route.useLoaderData>);
  return renderToStaticMarkup(createElement(Route.options.component as ComponentType));
}

afterEach(() => vi.restoreAllMocks());

describe("Voranmeldung mit unklarer Übermittlung", () => {
  it("bietet bis zur Klärung weder Mein ELSTER noch XML noch den Vermerk an", () => {
    const wege = ['href="/api/ustva/entwurf"', "Werte für Mein ELSTER kopieren", "Schon anders abgegeben?"];
    const vorher = seite({});
    for (const weg of wege) expect(vorher).toContain(weg);
    const unklar = seite({ unklar: UNKLAR });
    expect(unklar).toContain(">Klären</button>");
    for (const weg of wege) expect(unklar).not.toContain(weg);
  });

  it("zeigt eine unklare Dauerfristverlängerung, ohne dass man den Bereich erst aufklappt", () => {
    const html = seite({ dauerfristUnklar: UNKLAR });
    const bereich = html.match(/<section[^>]*aria-labelledby="ust-fristen"[^>]*>[\s\S]*?<\/section>/)![0];
    expect(html).toContain("Übermittlung vom 20.11.2026, 11:00 Uhr unklar.");
    // Der Hinweis steht nur in diesem Bereich; zugeklappt sieht ihn niemand
    expect(html.replace(bereich, "")).not.toContain("unklar.");
    expect(bereich).toMatch(/<details open="">/);
  });
});
