import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../server/functions/ausschuettung.ts", () => ({ reverseAusschuettungFn: {}, submitKapEStFn: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
import { AusschuettungCard, type Ausschuettung, type Data } from "./-ausschuettungen-teile.tsx";

const NACHWEIS = "Eingang bestätigt: Telefonat mit dem Finanzamt am 23.12.2026";
const eintrag = (transferTicket: string | null, message: string, hasPdf: boolean) =>
  ({
    id: "h1",
    kind: "send",
    ok: true,
    code: 0,
    message,
    transferTicket,
    hasPdf,
    createdAt: new Date("2026-07-05T10:00:00Z"),
  }) as Ausschuettung["history"][number];

function karte(history: Ausschuettung["history"]) {
  const a = {
    id: "a-1",
    unklar: null,
    beschlussDate: "2026-06-30",
    zufluss: "2026-07-01",
    brutto: 2_000_000,
    empfaenger: [],
    storniert: false,
    angemeldet: true,
    history,
    bescheinigungen: [],
  } as unknown as Ausschuettung;
  const data = { year: 2026, rechtsform: "gmbh", ausschuettungen: [a], today: "2026-07-06", mode: "eric", herstellerIdConfigured: true, certificate: null };
  return renderToStaticMarkup(createElement(AusschuettungCard, { data: data as unknown as Data, a }));
}

/** Eine geklärte Anmeldung hat kein Übertragungsprotokoll (#2941), /api/protokoll antwortete mit 404 */
it("Kapitalertragsteuer: der Verlauf verlinkt nach der Klärung kein Protokoll, das es nicht gibt", () => {
  expect(karte([eintrag("et7294", "Übermittelt.", true)])).toContain('href="/api/protokoll/h1"');
  const geklaert = karte([eintrag(null, NACHWEIS, false)]);
  expect(geklaert).toContain(NACHWEIS);
  expect(geklaert).not.toContain("/api/protokoll/");
});
