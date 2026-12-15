import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EinzelabschlussAblauf } from "./EinzelabschlussAblauf.tsx";

describe("Abschlussablauf des bilanzierenden Einzelunternehmens (#418)", () => {
  it.each([
    [false, false, "close-heading"],
    [true, false, "ebilanz-heading"],
    [true, true, null],
  ] as const)("Abgeschlossen %s / E-Bilanz erledigt %s", (closed, sent, ziel) => {
    const html = renderToStaticMarkup(
      createElement(EinzelabschlussAblauf, {
        data: { year: 2026, status: closed ? {} : null, issues: [], steuern: null, hinterlegung: null, ebilanz: { sent: sent ? {} : null, vermerk: null } },
      }),
    );
    expect(html).not.toMatch(/Ausschüttung|Hinterlegen|Hebesatz|Körperschaftsteuer/);
    if (ziel) expect(html).toContain(`href="#${ziel}"`);
    else expect(html).toContain("Alle Schritte sind erledigt");
  });
});
