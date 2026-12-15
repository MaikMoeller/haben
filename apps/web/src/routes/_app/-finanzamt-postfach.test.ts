import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../server/functions/finanzamt.ts", () => ({
  disablePostfachAutoFetch: {},
  enablePostfachAutoFetch: {},
  fetchFinanzamtPostfach: {},
  markPostfachDocument: {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
import { HERSTELLER_ID_DOCS, type ElsterSetup } from "../../components/ElsterSubmit.tsx";
import { Postfach } from "./-finanzamt-postfach.tsx";

const ZERTIFIKAT = { filename: "haben.pfx" };
const OHNE_ERIC: ElsterSetup = { mode: "simuliert", herstellerIdConfigured: false, certificate: ZERTIFIKAT };
const OHNE_ID: ElsterSetup = { mode: "eric", herstellerIdConfigured: false, certificate: ZERTIFIKAT };
const BEREIT: ElsterSetup = { mode: "eric", herstellerIdConfigured: true, certificate: ZERTIFIKAT };
const AUS = { enabled: false, since: null, lastLive: null };

const postfach = (setup: ElsterSetup, autoFetch: { enabled: boolean; since: string | null; lastLive: null } = AUS) =>
  renderToStaticMarkup(
    createElement(Postfach, {
      data: { ...setup, documents: [], lastFetch: null, pendingConfirmations: { test: 1, live: 0 }, autoFetch, today: "2026-11-29" } as never,
    }),
  );

describe("Postfach abrufen je nach Einrichtung (#2156)", () => {
  it("ohne ERiC: simulierter Testabruf mit PIN, gesetztem Testschalter und „Testweise abrufen“ wie bisher", () => {
    const html = postfach(OHNE_ERIC);
    expect(html).toContain('aria-label="Postfach abrufen"');
    expect(html).toContain("Zertifikats-PIN");
    expect(html).toContain("Nur Testübermittlung");
    expect(html).toContain("Echtübermittlung erst mit eingerichtetem ERiC (Einstellungen) und eigener Hersteller-ID.");
    expect(html).toContain(">Testweise abrufen</button>");
    expect(html).not.toContain("Hersteller-ID beantragen");
  });

  it("mit ERiC, aber ohne Hersteller-ID: ein Satz mit Link auf die Anleitung, kein PIN-Feld, kein Testschalter, kein Knopf", () => {
    const html = postfach(OHNE_ID);
    expect(html).toContain('<h2 id="postfach-abruf-heading">Postfach abrufen</h2>');
    expect(html).toContain("Zum Abrufen fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
    expect(html).toContain(
      `<a href="${HERSTELLER_ID_DOCS}" target="_blank" rel="noopener noreferrer">Hersteller-ID beantragen<span class="visually-hidden"> (öffnet in neuem Tab)</span></a>`,
    );
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Zertifikats-PIN");
    expect(html).not.toContain("Nur Testübermittlung");
    expect(html).not.toContain("<button");
    // „Rufe das Postfach erneut ab“ ginge nicht
    expect(html).not.toContain("noch nicht bestätigt");
    // Die Bescheide bleiben; der Leerzustand verweist nicht auf den Knopf, den es dann nicht gibt
    expect(html).toContain("Bescheide aus dem ELSTER-Postfach");
    expect(html).toContain("Noch nichts abgeholt.");
    expect(html).not.toContain("Mit „Postfach abrufen“");
  });

  it("ohne Hersteller-ID: ein früher eingeschalteter automatischer Abruf ruht und lässt sich noch ausschalten", () => {
    const html = postfach(OHNE_ID, { enabled: true, since: "2026-10-01", lastLive: null });
    // Der Hintergrundjob läuft ohne eigene Hersteller-ID nicht (`postfach.ts`)
    expect(html).toContain("Automatischer Abruf ist eingeschaltet seit 01.10.2026, läuft ohne eigene Hersteller-ID aber nicht.");
    expect(html).not.toContain("Automatischer Abruf ist an");
    expect(html).toContain(">Ausschalten</button>");
    expect(html).not.toContain("Zertifikats-PIN");
  });

  it("mit Hersteller-ID: Abruf wie bisher, der Testschalter lässt sich ausschalten", () => {
    const html = postfach(BEREIT);
    expect(html).toContain("Zertifikats-PIN");
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Nur Testübermittlung/);
    expect(html).toContain(">Testweise abrufen</button>");
    expect(html).toContain("1 Abholung noch nicht bestätigt.");
    expect(html).toContain("Noch nichts abgeholt. Mit „Postfach abrufen“ holst du Bescheide");
    expect(html).not.toContain("Hersteller-ID beantragen");
  });

  it("mit Hersteller-ID: eingeschalteter automatischer Abruf wie bisher", () => {
    const html = postfach(BEREIT, { enabled: true, since: "2026-10-01", lastLive: null });
    expect(html).toContain("Automatischer Abruf ist an seit 01.10.2026.");
    expect(html).toContain(">Ausschalten</button>");
  });
});
