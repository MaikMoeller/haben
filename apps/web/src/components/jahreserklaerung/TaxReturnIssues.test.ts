import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { cardIssues, sperrgrund, TaxReturnIssues, type TaxReturnIssue } from "./TaxReturnIssues.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

/*
 * Was die Abgabe einer Jahreserklärung sperrt, zählt der Status neben ihrem Namen, die Warnungen stehen in seinem Popover
 * (#2110). Der gesperrte Knopf nennt Screenreadern die Zahl, statt jede Warnung ein zweites Mal aufzuzählen.
 */

const firmendaten: TaxReturnIssue = { tone: "fehler", text: "In den Firmendaten fehlt Steuernummer.", link: "/einstellungen", bereich: "firma" };
const nullerklaerung: TaxReturnIssue = { tone: "fehler", text: "Keine Umsätze und keine Vorsteuer: eine Nullerklärung geht über das ELSTER-Portal." };
const voranmeldung: TaxReturnIssue = { tone: "hinweis", text: "Im Vorauszahlungssoll fehlen Voranmeldungen, die du nicht mit Haben gesendet hast." };

const laufend: TaxReturnIssue = { tone: "fehler", text: "Die Erklärung lässt sich erst nach Ablauf des Jahres übermitteln.", laufend: true };

describe("sperrgrund", () => {
  it("ist null, solange nur Hinweise da sind, die nicht sperren", () => {
    expect(sperrgrund([])).toBeNull();
    expect(sperrgrund([voranmeldung])).toBeNull();
  });

  it("zählt Warnungen ohne ihren Text und lässt Hinweise aus", () => {
    expect(sperrgrund([voranmeldung, firmendaten])).toBe("Gesperrt wegen einer Warnung.");
    expect(sperrgrund([firmendaten, voranmeldung, nullerklaerung])).toBe("Gesperrt wegen 2 Warnungen.");
  });

  it("verspricht keine Freigabe, die nie kommt: die Nullerklärung geht nur über das ELSTER-Portal", () => {
    expect(sperrgrund([nullerklaerung])).not.toMatch(/bis|geklärt|sobald/);
  });

  it("zählt das laufende Jahr nicht mit: Das sagt die Seite einmal neben dem Titel", () => {
    expect(sperrgrund([laufend])).toBeNull();
    expect(sperrgrund([laufend, firmendaten])).toBe("Gesperrt wegen einer Warnung.");
  });
});

describe("cardIssues", () => {
  it("zählt Warnungen und Hinweise getrennt, ohne das laufende Jahr", () => {
    expect(cardIssues([laufend, voranmeldung, firmendaten, nullerklaerung])).toMatchObject({ warnings: 2, hints: 1 });
  });

  it("stellt die Warnungen vor die Hinweise", () => {
    const html = renderToStaticMarkup(createElement("div", null, cardIssues([voranmeldung, firmendaten]).content));
    expect(html.indexOf(firmendaten.text)).toBeGreaterThan(-1);
    expect(html.indexOf(firmendaten.text)).toBeLessThan(html.indexOf(voranmeldung.text));
  });
});

describe("TaxReturnIssues", () => {
  it("sagt Screenreadern, welcher Banner warnt", () => {
    const html = renderToStaticMarkup(createElement(TaxReturnIssues, { issues: [voranmeldung, nullerklaerung] }));
    expect(html).toContain('<span class="visually-hidden">Warnung: </span>Keine Umsätze');
    expect(html).not.toContain("Warnung: </span>Im Vorauszahlungssoll");
  });
});

// GmbH und UG: Vor dem Jahresabschluss sperrt derselbe Hinweis beide Erklärungen, jede nennt ihn an ihrem Status
it("führt bei GmbH und UG zum Jahresabschluss", () => {
  const steuern: TaxReturnIssue = { tone: "fehler", text: "Hebesatz und Verlustvorträge fehlen; sie stehen beim Jahresabschluss.", link: "/abschluss" };
  expect(cardIssues([steuern]).warnings).toBe(1);
  expect(renderToStaticMarkup(createElement("div", null, cardIssues([steuern]).content))).toContain("<a>Zum Jahresabschluss</a>");
});

describe("Link zu einem Betrieb (Design 3-5)", () => {
  it("heißt „Zum Betrieb“, wenn der Hinweis einen Betrieb nennt, sonst „Zu den Betrieben“", () => {
    const betrieb: TaxReturnIssue = { tone: "fehler", text: "Der Name ist zu lang.", link: "/einstellungen", bereich: "konten", betrieb: "b1" };
    const ohne: TaxReturnIssue = { tone: "fehler", text: "Die Betriebe sind aus.", link: "/einstellungen", bereich: "konten" };
    expect(renderToStaticMarkup(createElement(TaxReturnIssues, { issues: [betrieb] }))).toContain("Zum Betrieb");
    expect(renderToStaticMarkup(createElement(TaxReturnIssues, { issues: [ohne] }))).toContain("Zu den Betrieben");
  });
});
