import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ausgeblendet: [] as string[] }));

vi.mock("../server/functions/dauerbelege.ts", () => ({ dismissDauerbelegZurRechnung: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({ ok: true }) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, className, to, search }: { children: ReactNode; className?: string; to: string; search: { beleg: string } }) =>
    createElement("a", { className, href: `${to}?beleg=${search.beleg}` }, children),
  useRouter: () => ({ invalidate: async () => {} }),
  useRouteContext: () => ({ ausgeblendet: state.ausgeblendet }),
}));

import { WiederkehrendeRechnung } from "./WiederkehrendeRechnung.tsx";

/* Der Hinweis an einer Rechnung über ein Jahr (#4479); wann er kommt, prüft belege/dauerbeleg-vorschlag.test.ts */
describe("Hinweis „Wiederkehrende Rechnung?“", () => {
  const rechnung = { id: "b1", supplierName: "Beispiel Versicherung AG" };
  const rendern = (vorschlagen: boolean) => renderToStaticMarkup(createElement(WiederkehrendeRechnung, { rechnung, vorschlagen }));

  beforeEach(() => {
    state.ausgeblendet = [];
  });

  it("führt auf das ausgefüllte Formular und lässt sich abstellen", () => {
    const html = rendern(true);
    expect(html).toContain('<section aria-label="Wiederkehrende Rechnung" class="banner banner-info">');
    expect(html).toContain('<a class="btn btn-sm" href="/dauerbelege/neu?beleg=b1">Als Dauerbeleg anlegen</a>');
    expect(html).toMatch(/<button type="button" class="btn btn-sm">Nicht mehr vorschlagen<\/button>/);
  });

  it("steht nicht ohne Vorschlag und nicht mit ausgeblendeten Dauerbelegen", () => {
    expect(rendern(false)).not.toContain("Wiederkehrende Rechnung");
    state.ausgeblendet = ["/dauerbelege"];
    expect(rendern(true)).not.toContain("Wiederkehrende Rechnung");
  });
});
