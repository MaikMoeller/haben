import { formatEuro } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { type Issue, Issues } from "../routes/_app/jahreserklaerung/-jahr-teile.tsx";
import { afaBuchenTexte, type AfaBuchenStand } from "../lib/offene-afa.ts";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("../routes/_app/jahreserklaerung/-jahr-senden.tsx", () => ({ FORM_LABEL: {}, SubmitPanel: () => null }));
vi.mock("../server/functions/annual.ts", () => ({ saveAnnualFigures: vi.fn() }));
vi.mock("../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));

/*
 * Fehlt beim Senden der Anlage EÜR nur die AfA des Jahres, bucht man sie direkt am Fehler (#2884): Knopf rechts im
 * Hinweis, dieselbe Rückfrage wie unter Anlagen mit Zahl der Anlagen und Summe der AfA.
 */

const stand = (teil: Partial<AfaBuchenStand> = {}): AfaBuchenStand => ({ jahr: 2025, anlagen: 2, summe: 720_000, fahrzeuge: [], buchbar: true, ...teil });

describe("afaBuchenTexte (#2884)", () => {
  it("benennt Knopf und Rückfrage nach dem, was gebucht wird, und nennt Zahl und Summe", () => {
    expect(afaBuchenTexte(stand())).toMatchObject({
      titel: "AfA 2025 buchen",
      was: "AfA",
      facts: [
        { label: "Anlagen", value: "2" },
        { label: "AfA 2025", value: formatEuro(720_000), strong: true },
      ],
    });
    expect(afaBuchenTexte(stand({ fahrzeuge: ["Leasingwagen"] })).titel).toBe("AfA und Privatnutzung 2025 buchen");
    expect(afaBuchenTexte(stand({ anlagen: 0, summe: 0, fahrzeuge: ["Leasingwagen"] }))).toMatchObject({ titel: "Privatnutzung 2025 buchen", facts: [] });
  });
});

describe("Issues mit Aktion (#2884)", () => {
  const afa: Issue = { tone: "fehler", text: "Für eine Anlage ist die AfA des Jahres noch nicht gebucht.", link: "/anlagen", aktion: "afa-buchen" };
  const knopf = createElement("button", { type: "button", className: "btn btn-sm" }, "AfA 2025 buchen");

  it("zeigt den Knopf rechts im Hinweis statt des Links", () => {
    const html = renderToStaticMarkup(createElement(Issues, { issues: [afa], warnungId: "euer-warnung", aktionen: { "afa-buchen": knopf } }));
    expect(html).toContain('class="banner banner-aktion"');
    expect(html).toContain('<button type="button" class="btn btn-sm">AfA 2025 buchen</button>');
    expect(html).not.toContain("Zu den Anlagen");
  });

  it("behält den Link, wenn sich das Jahr nicht buchen lässt", () => {
    const html = renderToStaticMarkup(createElement(Issues, { issues: [afa], warnungId: "euer-warnung", aktionen: { "afa-buchen": null } }));
    expect(html).not.toContain("banner-aktion");
    expect(html).toContain("<a>Zu den Anlagen</a>");
  });
});
