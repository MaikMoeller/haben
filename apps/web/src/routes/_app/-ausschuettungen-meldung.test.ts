import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Ein Storno, das der Server ablehnt: Die Karte teilt ihre Meldung mit der Sendekarte (`useAction`) */
const FEHLER = "Die Kapitalertragsteuer ist schon angemeldet; eine Korrektur geht über eine berichtigte Anmeldung.";
vi.mock("../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../lib/use-action.ts", () => ({
  useAction: () => ({ busy: false, notice: { tone: "danger", text: FEHLER }, setNotice: () => {}, run: async () => false }),
}));
vi.mock("../../server/functions/ausschuettung.ts", () => ({ reverseAusschuettungFn: {}, submitKapEStFn: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
import { AusschuettungCard, type Ausschuettung, type Data } from "./-ausschuettungen-teile.tsx";

const ausschuettung: Ausschuettung = {
  id: "a-1",
  unklar: null,
  beschlussDate: "2026-06-30",
  auszahlungstag: "2026-07-01",
  geschaeftsjahr: 2025,
  zufluss: "2026-07-01",
  brutto: 2_000_000,
  empfaenger: [
    {
      name: "Erika Muster",
      anteil: 10_000,
      brutto: 2_000_000,
      ausEinlagekonto: 0,
      ertrag: 2_000_000,
      kapest: 500_000,
      soli: 27_500,
      kist: 0,
      netto: 1_472_500,
      kirchensteuer: 0,
      religionsschluessel: null,
    },
  ],
  entryId: "buchung-a-1",
  createdAt: new Date("2026-06-30T10:00:00Z"),
  storniert: false,
  angemeldet: false,
  history: [],
  bescheinigungen: [],
};

const ZERTIFIKAT = { filename: "haben.pfx", validUntil: null };
const karte = (setup: Pick<Data, "mode" | "herstellerIdConfigured" | "certificate">) =>
  renderToStaticMarkup(
    createElement(AusschuettungCard, {
      data: { year: 2026, rechtsform: "gmbh", ausschuettungen: [ausschuettung], today: "2026-07-01", ...setup } as unknown as Data,
      a: ausschuettung,
    }),
  );
/** Was ohne Aufklappen zu sehen ist: alles außer dem Inhalt eines zugeklappten Abschnitts */
const sichtbar = (html: string) => html.replace(/<div class="form-section-inhalt">[\s\S]*?<\/form><\/div>/, "");

describe("Ausschüttung: Fehler beim Stornieren je nach Einrichtung (#2114)", () => {
  it("alles eingerichtet: die Meldung steht da", () => {
    expect(karte({ mode: "eric", herstellerIdConfigured: true, certificate: ZERTIFIKAT })).toContain(FEHLER);
  });

  it("mit ERiC ohne eigene Hersteller-ID: die Meldung steht trotzdem da", () => {
    expect(karte({ mode: "eric", herstellerIdConfigured: false, certificate: ZERTIFIKAT })).toContain(FEHLER);
  });

  it("ohne ERiC: die Meldung steht nicht nur im zugeklappten „Über ERiC senden“", () => {
    expect(sichtbar(karte({ mode: "simuliert", herstellerIdConfigured: false, certificate: null }))).toContain(FEHLER);
  });
});

describe("Ausschüttung: Sendekarte ohne eigene Karte in der Karte des Beschlusses (#2108)", () => {
  it("mit ERiC und Zertifikat, auch ohne Zertifikat: kein Rahmen um das Formular (DESIGN.md, Karte in Karte gibt es nicht)", () => {
    for (const certificate of [ZERTIFIKAT, null]) {
      // Die eine Karte ist die des Beschlusses selbst
      expect(karte({ mode: "eric", herstellerIdConfigured: true, certificate }).match(/class="card"/g)).toHaveLength(1);
    }
  });
});
