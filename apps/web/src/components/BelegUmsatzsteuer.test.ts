import type { SelfAssessedTax } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BelegUmsatzsteuer, UMSATZSTEUER_OPTIONEN } from "./BelegUmsatzsteuer.tsx";

const render = (value: SelfAssessedTax | null, { looksLikeReverseCharge = false, kleinunternehmer = false } = {}) =>
  renderToStaticMarkup(createElement(BelegUmsatzsteuer, { value, onChange: () => {}, looksLikeReverseCharge, kleinunternehmer, ohneVorsteuerabzug: false }));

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
    expect(hinweis(render(null, { looksLikeReverseCharge: true }))).toContain("Reverse Charge (§ 13b)");
    expect(hinweis(render(null))).not.toContain("Reverse Charge");
  });

  // #4171: Haben fragt nicht nach der Erwerbsschwelle, erklärt sie aber am Feld (§ 1a Abs. 3 bis 5 UStG)
  it("sagt dem Kleinunternehmer beim Erwerb, was er zahlt, ab wann das gilt und dass die Steuer zu den Kosten zählt", () => {
    const html = render("ig_erwerb", { kleinunternehmer: true });
    expect(hinweis(html)).toContain("bekommst sie als Kleinunternehmer nicht zurück");
    expect(hinweis(html)).toContain("12.500\u00a0€");
    expect(hinweis(html)).toContain("Alkohol, Tabak und Mineralöl");
    expect(hinweis(html)).toContain("USt-IdNr.");
    expect(details(html)).toContain("Kosten der Ware");
    expect(details(html)).toContain("keine Vorsteuer in Kz 61");
    expect(details(html)).not.toContain("als Vorsteuer wieder ab");
  });

  it("zeigt die Schwelle nur dem Kleinunternehmer und nur beim Erwerb", () => {
    expect(hinweis(render("ig_erwerb"))).toBe("");
    expect(details(render("ig_erwerb"))).toContain("Vorsteuer in Kz 61");
    for (const value of [null, "eu", "drittland", "bau"] as const) {
      expect(render(value, { kleinunternehmer: true }), String(value)).toBe(render(value));
    }
  });
});
