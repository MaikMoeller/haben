import type { SelfAssessedTax } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BelegUmsatzsteuer, UMSATZSTEUER_OPTIONEN } from "./BelegUmsatzsteuer.tsx";

const render = (value: SelfAssessedTax | null, looksLikeReverseCharge = false) =>
  renderToStaticMarkup(createElement(BelegUmsatzsteuer, { value, onChange: () => {}, looksLikeReverseCharge }));

/** Der Text im Hinweis am Feld, ohne die eingeklappten Details */
const hinweis = (html: string) => /class="field-hint"[^>]*>(.*?)<\/span>/.exec(html)?.[1] ?? "";
const details = (html: string) => /<details>(.*?)<\/details>/.exec(html)?.[1] ?? "";

describe("Umsatzsteuer am Beleg als Auswahl (#1975)", () => {
  it("heißt Umsatzsteuer, zeigt die Wahl und behält die Werte der Auswahl", () => {
    const html = render(null);
    expect(html).toContain("Umsatzsteuer");
    expect(html).toContain("Vom Lieferanten ausgewiesen");
    expect(UMSATZSTEUER_OPTIONEN.map((o) => o.value)).toEqual(["", "eu", "drittland", "bau", "ig_erwerb"]);
    expect(hinweis(html)).toBe("");
    expect(details(html)).toBe("");
  });

  it("verspricht beim normalen Beleg Vorsteuer nur, soweit ein Abzug möglich ist (#1802)", () => {
    expect(String(UMSATZSTEUER_OPTIONEN[0]!.description)).toContain("Vorsteuer gibt es, soweit die Steuer ausgewiesen ist und du sie abziehen darfst.");
  });

  it("nennt Kennzahlen nur in den Details, den Fachbegriff in Liste und Details", () => {
    for (const option of UMSATZSTEUER_OPTIONEN) expect(String(option.description), option.value).not.toMatch(/Kz|Kennzahl/);
    for (const value of ["eu", "drittland", "ig_erwerb"] as const) expect(details(render(value)), value).toMatch(/Kz \d+/);
    expect(details(render("eu"))).toContain("Reverse Charge");
    expect(details(render("ig_erwerb"))).toContain("Erwerbsteuer");
  });

  it("nennt die Kennzahlen je Wahl wie die Voranmeldung", () => {
    expect(details(render("eu"))).toContain("Kz 46");
    expect(details(render("eu"))).toContain("Kz 47");
    expect(details(render("eu"))).toContain("Kz 67");
    expect(details(render("drittland"))).toContain("Kz 84");
    expect(details(render("drittland"))).toContain("Kz 85");
    expect(details(render("drittland"))).toContain("Kz 67");
    expect(details(render("ig_erwerb"))).toContain("Kz 89");
    expect(details(render("ig_erwerb"))).toContain("Kz 93");
    expect(details(render("ig_erwerb"))).toContain("Kz 61");
  });

  it("rät bei Lieferant aus der EU ohne Steuer zu Reverse Charge oder Erwerb", () => {
    expect(hinweis(render(null, true))).toContain("Reverse Charge (§ 13b)");
    expect(hinweis(render(null, false))).not.toContain("Reverse Charge");
  });
});
