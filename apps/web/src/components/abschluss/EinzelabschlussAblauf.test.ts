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
        data: {
          year: 2026,
          status: closed ? {} : null,
          issues: [],
          afaBuchen: null,
          steuern: null,
          hinterlegung: null,
          ebilanz: { sent: sent ? {} : null, vermerk: null },
        },
      }),
    );
    expect(html).not.toMatch(/Ausschüttung|Hinterlegen|Hebesatz|Körperschaftsteuer/);
    if (ziel) expect(html).toContain(`href="#${ziel}"`);
    else expect(html).toContain("Alle Schritte sind erledigt");
  });

  it.each([
    [true, "close-heading"],
    [false, "issues-heading"],
  ])("Fehlt nur die AfA und bucht der Abschluss sie mit (%s), ist Abschließen der nächste Schritt (#3545)", (mitAbschluss, ziel) => {
    const data = { year: 2025, status: null, issues: [{ tone: "fehler", afa: true as const }], afaBuchen: { mitAbschluss }, steuern: null };
    const html = renderToStaticMarkup(createElement(EinzelabschlussAblauf, { data: { ...data, hinterlegung: null, ebilanz: null } }));
    expect(html).toContain(`href="#${ziel}"`);
  });
});
