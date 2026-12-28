import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OffeneFristen } from "./-fristen-tabelle.tsx";
import { Vertragsfristen } from "./-vertragsfristen.tsx";

type Eigenschaften = Parameters<typeof Vertragsfristen>[0];

const software: Eigenschaften["fristen"][number] = {
  id: "vertrag-1-2027-01-31",
  art: "vertrag",
  datum: "2027-01-31",
  titel: "Letzter Kündigungstag für Buchhaltungssoftware",
  detail: "Cloudwerk GmbH, Vertragsende 30.04.2027, sonst Verlängerung um 12 Monate",
  status: "offen",
  link: "/dauerbelege/software",
  vertrag: { name: "Buchhaltungssoftware", ende: "2027-04-30" },
};
const karte = (fristen: Eigenschaften["fristen"]) => renderToStaticMarkup(createElement(Vertragsfristen, { fristen, today: "2027-01-10" }));

describe("Karte „Vertragsfristen“ (#4050)", () => {
  it("fehlt ohne Vertragsfristen ganz", () => expect(karte([])).toBe(""));

  it("nennt Kündigungstag, Vertrag mit Link und Vertragsende unter eigener Überschrift", () => {
    const html = karte([software]);
    expect(html).toContain('<h2 id="vertragsfristen">Vertragsfristen</h2>');
    expect(html).toContain('<a href="/dauerbelege/software">Buchhaltungssoftware</a>');
    expect(html).toContain(">31.01.2027<");
    expect(html).toContain(">30.04.2027<");
    expect(html).toContain(software.detail);
  });

  it("eine abgehakte bleibt als „Abgehakt“ stehen", () => {
    expect(karte([{ ...software, status: "erledigt" }])).toContain("Abgehakt");
    expect(karte([software])).not.toContain("Abgehakt");
  });

  it("die Tabelle der Steuerfristen kennt die Art trotzdem, falls eine hineingerät", () => {
    expect(renderToStaticMarkup(createElement(OffeneFristen, { fristen: [software], today: "2027-01-10" }))).toContain("Vertrag");
  });
});
