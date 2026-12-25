import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #1287: Der Reiter „Vorauszahlungen herabsetzen“ liest den Haken „Keine Einkommensteuer-Vorauszahlungen
 * festgesetzt“. Diese Prüfung geht durch die Seite, nicht nur durch den Text: sie zeigt, dass die Angabe aus den
 * Daten am Reiter ankommt und das Formular trotzdem steht.
 */

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../server/functions/finanzamt.ts", () => ({
  disablePostfachAutoFetch: {},
  enablePostfachAutoFetch: {},
  fetchFinanzamtPostfach: {},
  getFinanzamt: {},
  sendFinanzamtBankChange: {},
  sendFinanzamtMessage: {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useLoaderData: () => state.data }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
import type { Basis } from "./-finanzamt-daten.ts";
import { Route } from "./finanzamt.tsx";

/** Zahlen der Herabsetzung; Nullen genügen, es geht um den Hinweis darüber */
const basis: Basis = {
  year: 2026,
  until: "2026-11-01",
  profitSoFar: 0,
  profitForecast: 0,
  profitLastYear: 0,
  einkunftsart: "gewerbe",
};

function fixture(keineVorauszahlungen: boolean, letzteVorauszahlung: { betrag: number; datum: string } | null = null) {
  return {
    company: { name: "Mustermann IT", finanzamt: "Finanzamt Regensburg", steuernummer: "198/113/10010", iban: "DE89370400440532013000" },
    taxAccount: null,
    konten: [],
    person: { vorname: "Max", name: "Mustermann" },
    issues: [],
    bankIssues: [],
    unklar: { nachricht: null, vorauszahlung: null, bankverbindung: null },
    documents: [],
    lastFetch: null,
    pendingConfirmations: { test: 0, live: 0 },
    autoFetch: { enabled: false, lastRun: null, lastError: null },
    basis,
    letzteVorauszahlung,
    keineVorauszahlungen,
    messages: [],
    certificate: null,
    mode: "simuliert",
    herstellerIdConfigured: false,
    today: "2026-11-14",
  };
}

const render = () => renderToStaticMarkup(createElement(Route.options.component as ComponentType));

describe("Finanzamt: Hinweis bei gesetztem Haken (#1287)", () => {
  beforeEach(() => {
    state.data = fixture(false);
  });

  it("erklärt den Antrag bei gesetztem Haken als gegenstandslos und lässt das Formular stehen", () => {
    state.data = fixture(true);
    const html = render();
    expect(html).toContain("keine Vorauszahlungen festgesetzt");
    expect(html).toContain("gegenstandslos");
    expect(html).not.toContain("NaN");
    // Das Formular bleibt erreichbar: die Überschrift des Antrags und der Knopf zum Absenden stehen weiter da
    expect(html).toContain("Einkommensteuer-Vorauszahlungen 2026");
    expect(html).toContain("Prüfen und testweise senden");
  });

  it("zeigt ohne Haken keinen Hinweis", () => {
    expect(render()).not.toContain("gegenstandslos");
  });
});

describe("Finanzamt: bisherige Vorauszahlung vorbelegt (#1629)", () => {
  const FELD = /<input[^>]*placeholder="laut letztem Bescheid"[^>]*>/;

  it("mit der letzten zugeordneten Zahlung, im Feld und im Antrag", () => {
    state.data = fixture(false, { betrag: 150_000, datum: "2026-09-10" });
    const html = render();
    expect(html.match(FELD)?.[0]).toContain('value="1.500,00"');
    expect(html).toContain("Zuletzt zugeordnet: 1.500,00\u00a0€ am 10.09.2026. Es gilt der Betrag aus dem Bescheid.");
    expect(html).toContain("1.500,00\u00a0€");
  });

  it("ohne Zahlung bleibt das Feld leer", () => {
    state.data = fixture(false);
    const html = render();
    expect(html.match(FELD)?.[0]).toContain('value=""');
    expect(html).not.toContain("Zuletzt zugeordnet");
  });
});
