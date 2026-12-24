import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("../../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../../server/functions/eric.ts", () => ({ getElsterAuftrag: {} }));
vi.mock("../../../server/functions/zm.ts", () => ({ getZm: {}, submitZmMeldung: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useLoaderData: () => state.data }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  notFound: () => new Error("notFound"),
  useNavigate: () => async () => {},
  useRouter: () => ({ invalidate: async () => {} }),
}));
import { EricHinweis } from "../../../components/EricHinweis.tsx";
import { Route } from "./zm.$quartal.tsx";

describe("ZM-Seite: Hinweis bei fehlender Einrichtung", () => {
  it("sagt nicht, dass nichts ans Finanzamt geht: die ZM geht an das BZSt", () => {
    state.data = {
      mode: "simuliert",
      period: { year: 2026, month: 41 },
      quartale: [{ year: 2026, month: 41 }],
      issues: [],
      zeilen: [],
      quellen: [],
      kz21: null,
      kz41: null,
      frist: "2026-04-25",
      sent: false,
      submissions: [],
      naechste: { zeilen: [], berichtigt: false },
      bestaetigung: { moeglich: false, offen: 0 },
    };
    const Seite = (Route as unknown as { options: { component: ComponentType } }).options.component;
    const html = renderToStaticMarkup(createElement(Seite));
    expect(html).toContain(renderToStaticMarkup(createElement(EricHinweis, { empfaenger: "Bundeszentralamt für Steuern" })));
    expect(html).not.toContain(renderToStaticMarkup(createElement(EricHinweis)));
  });
});
