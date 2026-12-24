import { formatEuro } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TaxReturnIssues, type TaxReturnIssue } from "./jahreserklaerung/TaxReturnIssues.tsx";
import { afaBuchenTexte, type AfaBuchenStand } from "../lib/offene-afa.ts";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

/*
 * Fehlt beim Senden der Anlage EÜR nur die AfA des Jahres, bucht man sie direkt am Fehler (#2884): Knopf rechts im
 * Hinweis, dieselbe Rückfrage wie unter Anlagen mit Zahl der Anlagen und Summe der AfA.
 */

const stand = (teil: Partial<AfaBuchenStand> = {}): AfaBuchenStand => ({
  jahr: 2025,
  anlagen: 2,
  summe: 720_000,
  restbuchwert: 0,
  fahrzeuge: [],
  buchbar: true,
  ...teil,
});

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

describe("TaxReturnIssues mit Aktion (#2884)", () => {
  const afa: TaxReturnIssue = { tone: "fehler", text: "Für eine Anlage ist die AfA des Jahres noch nicht gebucht.", link: "/anlagen", aktion: "afa-buchen" };
  const knopf = createElement("button", { type: "button", className: "btn btn-sm" }, "AfA 2025 buchen");

  it("zeigt den Knopf rechts im Hinweis statt des Links", () => {
    const html = renderToStaticMarkup(createElement(TaxReturnIssues, { issues: [afa], aktionen: { "afa-buchen": knopf } }));
    expect(html).toContain('class="banner banner-aktion"');
    expect(html).toContain('<button type="button" class="btn btn-sm">AfA 2025 buchen</button>');
    expect(html).not.toContain("Zu den Anlagen");
  });

  it("behält den Link, wenn sich das Jahr nicht buchen lässt", () => {
    const html = renderToStaticMarkup(createElement(TaxReturnIssues, { issues: [afa], aktionen: { "afa-buchen": null } }));
    expect(html).not.toContain("<button");
    expect(html).toContain("<a>Zu den Anlagen</a>");
  });
});
