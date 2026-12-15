import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Der Block „Berichtigung nach § 15a“ (#3144) speichert über Server-Funktionen; gerendert wird hier nur das Markup
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({ ok: true }) }));
vi.mock("../../server/functions/annual.ts", () => ({ saveBerichtigung15a: () => {}, deleteBerichtigung15a: () => {} }));

import { EuerTabelle } from "./EuerTabelle.tsx";
import type { Data } from "./typen.ts";
import { UstTabelle } from "./UstTabelle.tsx";

const ust = {
  steuer: 97280,
  figures: { base19: 512000, tax19: 97280, base7: 0, tax7: 0, vorsteuer: 0 },
  kz48Gesperrt: [],
  erklaert: {},
  anzeige: { vorauszahlungen: 20000, abschluss: 77280, ausVermerk: { vorauszahlungen: false, abschluss: false } },
  berichtigung15a: null,
  kz64Voranmeldungen: 0,
};
const euer = { einnahmen: 609280, ausgaben: 100000, gewinn: 509280, erklaert: {} };
const euerRows = {
  einnahmen: [{ key: "steuerpflichtig", label: "Umsatzsteuerpflichtige Betriebseinnahmen", kz: "E6000401", amount: 512000 }],
  ausgaben: [],
  korrekturen: [],
  privat: [{ key: "entnahmen", label: "Entnahmen", kz: "E6006601", amount: 0 }],
};
const data = { ust, euer, euerRows, versteuerung: "soll", rechtsform: "einzelunternehmen" } as unknown as Data;

const html = (komponente: typeof UstTabelle) => renderToStaticMarkup(createElement(komponente, { data }));
/** Die Tabellenzeile, deren Beschriftung mit `label` beginnt */
const zeile = (markup: string, label: string) => {
  const treffer = markup.match(new RegExp(`<tr[^>]*><th[^>]*>${label}.*?</tr>`));
  expect(treffer, `keine Zeile „${label}“`).not.toBeNull();
  return treffer![0];
};

/** Alles vor und alles in der eingeklappten Zeile mit den Einzelzeilen (Accordion in der Karte, #355) */
const GRUPPE = '<div class="accordion accordion-in-karte">';
const teile = (markup: string) => {
  const index = markup.indexOf(GRUPPE);
  expect(index, "keine Zeile zum Aufklappen").toBeGreaterThan(-1);
  return { davor: markup.slice(0, index), gruppe: markup.slice(index) };
};

describe("UstTabelle", () => {
  it("zeigt die Summen offen und die Einzelzeilen in der Gruppe", () => {
    const { davor, gruppe } = teile(html(UstTabelle));
    expect(zeile(davor, "Umsatzsteuer")).toContain("972,80");
    expect(zeile(davor, "Vorauszahlungssoll")).toContain("200,00");
    expect(zeile(davor, "Abschlusszahlung")).toContain("772,80");
    expect(davor).not.toContain("Umsätze zu 19 %");
    expect(gruppe).toContain("Umsätze zu 19 %");
    expect(gruppe).toContain("Abziehbare Vorsteuer aus Rechnungen");
  });

  it("klappt die Gruppe zu", () => {
    const { gruppe } = teile(html(UstTabelle));
    expect(gruppe).toMatch(/<details(?![^>]*\bopen)[^>]*>/);
    expect(gruppe).toContain("Zeilen mit Kennzahl");
  });

  it("nennt eine Erstattung Erstattung", () => {
    const erstattung = { ...data.ust, steuer: -5000, anzeige: { ...data.ust.anzeige, abschluss: -5000 } };
    const markup = renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: erstattung } as Data }));
    expect(teile(markup).davor).toContain("Erstattung");
    expect(teile(markup).davor).toContain("Überschuss");
  });

  it("zeigt Überschuss und Erstattung ohne Minus, die Beschriftung nennt die Richtung (#1412)", () => {
    const erstattung = { ...data.ust, steuer: -11638, anzeige: { ...data.ust.anzeige, vorauszahlungen: 0, abschluss: -11638 } };
    const { davor } = teile(renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: erstattung } as Data })));
    for (const label of ["Überschuss", "Erstattung"]) {
      expect(zeile(davor, label)).toContain("116,38");
      expect(zeile(davor, label), `${label} mit Vorzeichen`).not.toMatch(/[-−]\s*116,38/);
    }
  });

  it("auch mit Vermerk steht die Erstattung ohne Minus; Umsatzsteuer und Abschlusszahlung bleiben positiv", () => {
    const vermerk = { ...data.ust, anzeige: { vorauszahlungen: 0, abschluss: -2500, ausVermerk: { vorauszahlungen: true, abschluss: true } } };
    const mitVermerk = teile(renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: vermerk } as Data }))).davor;
    expect(zeile(mitVermerk, "Erstattung laut Vermerk")).toContain("25,00");
    expect(zeile(mitVermerk, "Erstattung laut Vermerk")).not.toMatch(/[-−]\s*25,00/);
    const { davor } = teile(html(UstTabelle));
    expect(zeile(davor, "Umsatzsteuer")).toContain("972,80");
    expect(zeile(davor, "Abschlusszahlung")).toContain("772,80");
  });

  it("Überschuss mit schon gezahlten Vorauszahlungen: die Abzugszeile behält ihr Vorzeichen, die Summenzeilen nennen die Richtung", () => {
    const gemischt = { ...data.ust, steuer: -11638, anzeige: { ...data.ust.anzeige, vorauszahlungen: 20000, abschluss: -31638 } };
    const { davor } = teile(renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: gemischt } as Data })));
    expect(zeile(davor, "Überschuss")).toMatch(/>116,38/);
    expect(zeile(davor, "Vorauszahlungssoll")).toMatch(/[-−]200,00/);
    expect(zeile(davor, "Erstattung")).toMatch(/>316,38/);
  });

  it("zeigt die Minderung bei Forderungsausfall (Kz 650) nur mit Betrag, als Angabe ohne Steuer (#1809)", () => {
    const label = "Minderung der Bemessungsgrundlage bei Forderungsausfall";
    expect(teile(html(UstTabelle)).gruppe).not.toContain(label);
    const mitAusfall = { ...data.ust, figures: { ...data.ust.figures, kz50: 150000 } };
    const { gruppe } = teile(renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: mitAusfall } as Data })));
    expect(zeile(gruppe, label)).toContain("650");
    expect(zeile(gruppe, label)).toContain("1.500,00");
  });
});

describe("UstTabelle: Berichtigung nach § 15a (#3144)", () => {
  const berichtigung15a = {
    grundstueckeAbziehbar: 0,
    grundstueckeZurueck: 2_225_000,
    andereAbziehbar: 120_000,
    andereZurueck: 0,
    einmaligAbziehbar: 0,
    einmaligZurueck: 0,
    gruende: ["veraeusserung"],
    begruendung: null,
    notiz: "Berechnung der Steuerberatung",
    geaendertAm: new Date("2026-03-01"),
  };
  const mit = () => renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, ust: { ...data.ust, berichtigung15a } } as Data }));

  // „Nicht eingetragen“ las sich wie eine offene Aufgabe; die meisten haben keine Berichtigung (design-pruefen)
  it("ohne Eintrag: keine Zeilen nach § 15a, der Block sagt „Keine“", () => {
    const markup = html(UstTabelle);
    expect(markup).not.toContain("(§\u00a015a UStG)");
    expect(markup).toContain("Berichtigung nach § 15a");
    expect(markup).toMatch(/Berichtigung nach § 15a<\/[^>]+>.*?Keine</);
  });

  // Kz 357 und 359: Jahresdokumentation E50 2026, Blatt „USt2A - Kennzahlen“ (E3008901, E3008902)
  it("zeigt die Summen in den Zeilen mit Kennzahl, abziehbar mit Minus, mit Kz 357 und 359", () => {
    const { davor, gruppe } = teile(mit());
    expect(davor).not.toContain("(§\u00a015a UStG)");
    // Klartext zuerst, der Paragraf dahinter (DESIGN.md)
    const abziehbar = zeile(gruppe, "Nachträglich abziehbare Vorsteuer \\(§\u00a015a UStG\\)");
    const zurueck = zeile(gruppe, "Zurückzuzahlende Vorsteuer \\(§\u00a015a UStG\\)");
    expect(abziehbar).toMatch(/[-−]1\.200,00/);
    expect(abziehbar).toMatch(/mono">\s*357</);
    expect(zurueck).toContain("22.250,00");
    expect(zurueck).toMatch(/mono">\s*359</);
  });

  it("nennt im Kopf des Blocks, was eingetragen ist", () => {
    expect(mit()).toMatch(/1\.200,00\s€ abziehbar, 22\.250,00\s€ zurückzuzahlen/);
  });

  // Kz 64 der Voranmeldung trägt die Richtung im Vorzeichen: zurückzuzahlen mit Minus, das Kz 83 erhöht; die Erklärung kennt
  // kein Vorzeichen dafür, deshalb in Worten
  it("nennt die Kz 64 der gesendeten oder vermerkten Voranmeldungen in Worten über dem Formular, ohne sie keinen Satz dazu", () => {
    const mitKz64 = (kz64Voranmeldungen: number) =>
      renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, year: 2026, ust: { ...data.ust, kz64Voranmeldungen } } as Data }));
    expect(mitKz64(-22_250_00)).toContain("Kz\u00a064 der gesendeten oder vermerkten Voranmeldungen 2026: zusammen 22.250,00\u00a0€ zurückzuzahlen.");
    expect(mitKz64(1_200_00)).toContain("Kz\u00a064 der gesendeten oder vermerkten Voranmeldungen 2026: zusammen 1.200,00\u00a0€ nachträglich abziehbar.");
    expect(mitKz64(0)).not.toContain("vermerkten Voranmeldungen");
  });

  // In der Bilanz fehlt die Berichtigung, bis jemand sie bucht; in der EÜR zählt sie ohne Buchung (§ 9b Abs. 2 EStG)
  it("sagt nur bei Bilanz, dass Aufwand oder Ertrag eine freie Buchung braucht", () => {
    const art = (gewinnermittlung: "euer" | "bilanz") => renderToStaticMarkup(createElement(UstTabelle, { data: { ...data, gewinnermittlung } as Data }));
    expect(art("bilanz")).toContain("Aufwand oder Ertrag daraus buchst du selbst als freie Buchung.");
    expect(art("euer")).not.toContain("freie Buchung");
  });
});

describe("EuerTabelle", () => {
  it("zeigt den IAB-Abzug mit Minus vor dem Gewinn", () => {
    const korrekturen = [{ key: "iabAbzug", label: "Investitionsabzugsbetrag", kz: "E6004804", amount: 200_000 }] as const;
    const mitIab = { ...data, euerRows: { ...data.euerRows, korrekturen: [...korrekturen] } };
    const { davor } = teile(renderToStaticMarkup(createElement(EuerTabelle, { data: mitIab })));
    expect(zeile(davor, "Investitionsabzugsbetrag")).toContain("-2.000,00");
  });

  it("zeigt Summen und Gewinn offen, Zeilen mit Feldkennung in der Gruppe", () => {
    const { davor, gruppe } = teile(html(EuerTabelle));
    expect(zeile(davor, "Summe Betriebseinnahmen")).toContain("6.092,80");
    expect(zeile(davor, "Summe Betriebsausgaben")).toContain("1.000,00");
    expect(zeile(davor, "Gewinn")).toContain("5.092,80");
    expect(davor).not.toContain("E6000401");
    expect(gruppe).toContain("Zeilen mit Feldkennung");
    expect(gruppe).toContain("E6000401");
    expect(gruppe).toContain("E6006601");
  });

  it("nennt einen negativen Gewinn Verlust", () => {
    const verlust = { ...data.euer, gewinn: -100 };
    const markup = renderToStaticMarkup(createElement(EuerTabelle, { data: { ...data, euer: verlust } as Data }));
    expect(teile(markup).davor).toContain("Verlust");
  });
});
