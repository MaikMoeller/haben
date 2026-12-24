import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { companySchema } from "../../server/modules/stammdaten/company.ts";
import { ErsteMeldungen, erklaerungsjahre } from "./ErsteMeldungen.tsx";

const html = (ersteVoranmeldung: string | null, ersteJahreserklaerung: number | null) =>
  renderToStaticMarkup(createElement(ErsteMeldungen, { company: { ersteVoranmeldung, ersteJahreserklaerung } }));

describe("Erste Voranmeldung und Jahreserklärung aus Haben (#3662)", () => {
  it("leer steht da, was ohne Angabe gilt", () => {
    expect(html(null, null).match(/Ab der ersten Buchung/g)).toHaveLength(2);
    expect(html(null, null)).toContain('name="ersteVoranmeldung" value=""');
  });

  it("zeigt die gespeicherten Angaben", () => {
    expect(html("2026-11", 2025)).toContain("November 2026");
    expect(html("2026-11", 2025)).toContain('name="ersteJahreserklaerung" value="2025"');
  });

  it("bietet das nächste Jahr bis zehn zurück und ein älteres gespeichertes an", () => {
    expect(erklaerungsjahre(2026, null)).toEqual([2027, 2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016]);
    expect(erklaerungsjahre(2026, 2025)).toHaveLength(12);
    expect(erklaerungsjahre(2026, 2012).at(-1)).toBe(2012);
  });

  it("der Server nimmt nur echte Monate und Jahre; ohne Angabe bleibt das Gespeicherte", () => {
    const { ersteVoranmeldung, ersteJahreserklaerung } = companySchema.shape;
    expect(["2026-11", null, undefined].map((wert) => ersteVoranmeldung.safeParse(wert).success)).toEqual([true, true, true]);
    expect(["2026-13", "2026-1", "", "1999-12"].map((wert) => ersteVoranmeldung.safeParse(wert).success)).toEqual([false, false, false, false]);
    expect([2025, null, undefined, 1999, 2025.5].map((wert) => ersteJahreserklaerung.safeParse(wert).success)).toEqual([true, true, true, false, false]);
  });
});
