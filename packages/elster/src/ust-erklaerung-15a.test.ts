import type { Berichtigung15a } from "@haben/core";
import { describe, expect, it } from "vitest";
import { checkXml } from "./fake-client.ts";
import { buildUstErklaerungXml, ustErklaerungLeer, ustErklaerungResult, type UstErklaerungFigures } from "./ust-erklaerung.ts";

// Berichtigung nach § 15a in der Umsatzsteuererklärung (#3144); Feldkennungen und Regeln: ERiC-Jahresdokumentation E50 2026

const base = {
  year: 2026,
  steuernummer13: "2893081508152",
  bundesland: "BW",
  absender: { name: "Tris Software", strasse: "Hauptstr. 1", plz: "70173", ort: "Stuttgart" },
  herstellerId: "74931",
  produktVersion: "0.1.0",
  test: true,
};

const keine: Berichtigung15a = {
  grundstueckeAbziehbar: 0,
  grundstueckeZurueck: 0,
  andereAbziehbar: 0,
  andereZurueck: 0,
  einmaligAbziehbar: 0,
  einmaligZurueck: 0,
  gruende: [],
};

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
const order = (xml: string, names: string[]) => names.map((n) => xml.indexOf(`<${n}>`));
const xmlMit = (figures: UstErklaerungFigures, year = 2026) => buildUstErklaerungXml({ ...base, year, versteuerung: "ist", figures });

describe("Berichtigung des Vorsteuerabzugs nach § 15a UStG", () => {
  const umsatz = { base19: 1_000_000, tax19: 190_000, base7: 0, tax7: 0, vorsteuer: 40_000, vorauszahlungen: 120_000 };

  it("schreibt Art, Gründe, Beträge und Summen und überträgt die Summen in die Berechnung", () => {
    const ber15a: Berichtigung15a = {
      ...keine,
      grundstueckeZurueck: 2_225_000,
      andereAbziehbar: 30_000,
      einmaligAbziehbar: 12_345,
      einmaligZurueck: 5_000,
      gruende: ["veraeusserung", "kleinunternehmer", "vermietung", "andere"],
      begruendung: "Büro seit Juli\nsteuerfrei vermietet",
    };
    const xml = xmlMit({ ...umsatz, ber15a });
    expect(checkXml(xml)).toBeUndefined();
    // Art aus den Zeilen mit Betrag
    expect([tag(xml, "E3007601"), tag(xml, "E3008501"), tag(xml, "E3008601")]).toEqual(["1", "1", "1"]);
    expect([tag(xml, "E3007801"), tag(xml, "E3007802"), tag(xml, "E3007803"), tag(xml, "E3007804")]).toEqual(["X", undefined, undefined, "X"]);
    // Nutzungsänderung, sobald eine Unterart gewählt ist; Begründung in einer Zeile
    expect([tag(xml, "E3007901"), tag(xml, "E3008001"), tag(xml, "E3008202"), tag(xml, "E3008401")]).toEqual(["X", "X", undefined, "X"]);
    expect(tag(xml, "E3008402")).toBe("Büro seit Juli steuerfrei vermietet");
    expect([tag(xml, "E3008701"), tag(xml, "E3008702"), tag(xml, "E3008801"), tag(xml, "E3008802")]).toEqual([undefined, "22250,00", "300,00", undefined]);
    expect([tag(xml, "E3008803"), tag(xml, "E3008804")]).toEqual(["123,45", "50,00"]);
    expect([tag(xml, "E3008901"), tag(xml, "E3008902")]).toEqual(["423,45", "22300,00"]);
    // Berechnung: 1.900,00 − 400,00 − 423,45 = 1.076,55 verbleibend; zuzüglich 22.300,00 zurückzuzahlen
    expect(tag(xml, "E3009801")).toBe("1900,00");
    expect(tag(xml, "E3009901")).toBe("400,00");
    expect(tag(xml, "E3010001")).toBe("423,45");
    expect(tag(xml, "E3010201")).toBe("1076,55");
    expect(tag(xml, "E3009701")).toBe("22300,00");
    expect(tag(xml, "E3010601")).toBe("23376,55");
    expect(tag(xml, "E3011101")).toBe("23376,55");
    expect(tag(xml, "E3011401")).toBe("22176,55");
    expect(ustErklaerungResult({ ...umsatz, ber15a })).toEqual({ steuer: 2_337_655, abschluss: 2_217_655 });
    // Reihenfolge laut E50-2026.xsd: nach der Vorsteuer, vor der Berechnung; in der Berechnung abziehbar vor dem verbleibenden Betrag
    const abschnitte = order(xml, ["Abz_VoSt", "Ber_VoSt_15a", "Aend_Verh", "Grund_Aend_Verh", "Nutz_aend", "VoSt_Ber_Betr", "Berech_USt"]);
    expect(abschnitte).toEqual([...abschnitte].sort((a, b) => a - b));
    const berechnung = order(xml, ["E3009801", "E3009901", "E3010001", "E3010201", "E3009701", "E3010601", "Verbl_USt"]);
    expect(berechnung).toEqual([...berechnung].sort((a, b) => a - b));
  });

  it("lässt den Abschnitt ohne Betrag weg, auch wenn Gründe gewählt sind", () => {
    const xml = xmlMit({ ...umsatz, ber15a: { ...keine, gruende: ["veraeusserung"] } });
    expect(xml).not.toContain("Ber_VoSt_15a");
    expect(xml).not.toContain("E3010001");
    expect(xml).not.toContain("E3009701");
    expect(tag(xml, "E3010201")).toBe(tag(xml, "E3010601"));
  });

  it("schreibt je Seite die Summe nur mit Betrag darunter (USt_30902/30903) und überträgt nur sie (USt_30470/30480)", () => {
    const xml = xmlMit({ ...umsatz, ber15a: { ...keine, andereZurueck: 80_000, gruende: ["entnahme"] } });
    expect(tag(xml, "E3008902")).toBe("800,00");
    expect(xml).not.toContain("E3008901");
    expect(xml).not.toContain("E3010001");
    expect(tag(xml, "E3009701")).toBe("800,00");
    expect(tag(xml, "E3010201")).toBe("1500,00");
    expect(tag(xml, "E3010601")).toBe("2300,00");
  });

  it("rechnet nur § 15a ohne Umsätze und Vorsteuer: abziehbar mit verbleibendem Betrag, zurückzuzahlen nur im Ergebnis", () => {
    const leer = { base19: 0, tax19: 0, base7: 0, tax7: 0, vorsteuer: 0, vorauszahlungen: 0 };
    const abziehbar = xmlMit({ ...leer, ber15a: { ...keine, grundstueckeAbziehbar: 50_000, gruende: ["besteuerungsform"] } });
    expect(abziehbar).not.toContain("E3009801");
    expect([tag(abziehbar, "E3010001"), tag(abziehbar, "E3010201"), tag(abziehbar, "E3010601")]).toEqual(["500,00", "-500,00", "-500,00"]);
    const zurueck = xmlMit({ ...leer, ber15a: { ...keine, grundstueckeZurueck: 50_000, gruende: ["besteuerungsform"] } });
    expect(zurueck).not.toContain("E3010201");
    expect([tag(zurueck, "E3009701"), tag(zurueck, "E3010601"), tag(zurueck, "E3011401")]).toEqual(["500,00", "500,00", "500,00"]);
  });

  it("zählt § 15a bei der Prüfung auf eine leere Erklärung mit", () => {
    const leer = { base19: 0, tax19: 0, base7: 0, tax7: 0, vorsteuer: 0, vorauszahlungen: 0 };
    expect(ustErklaerungLeer({ ...leer, ber15a: keine })).toBe(true);
    expect(ustErklaerungLeer({ ...leer, ber15a: { ...keine, einmaligZurueck: 1 } })).toBe(false);
  });

  it("schreibt die Begründung nur mit „andere Gründe“ (USt_30936) und ohne Begründung kein leeres Feld", () => {
    const ohneAndere = xmlMit({ ...umsatz, ber15a: { ...keine, andereAbziehbar: 100, gruende: ["eigennutzung"], begruendung: "übrig" } });
    expect([tag(ohneAndere, "E3007901"), tag(ohneAndere, "E3008202"), tag(ohneAndere, "E3008402")]).toEqual(["X", "X", undefined]);
    const ohneText = xmlMit({ ...umsatz, ber15a: { ...keine, andereAbziehbar: 100, gruende: ["andere"], begruendung: "  " } });
    expect(ohneText).not.toContain("E3008402");
    expect(tag(ohneText, "E3008401")).toBe("X");
  });

  it("lehnt eine Begründung mit Zeichen ab, die ELSTER nicht annimmt, und ersetzt typografische", () => {
    const mit = (begruendung: string) => xmlMit({ ...umsatz, ber15a: { ...keine, andereAbziehbar: 100, gruende: ["andere"], begruendung } });
    // Im XML maskiert wie jeder Text (escapeXml)
    expect(tag(mit("Mieter – „neu“"), "E3008402")).toBe("Mieter - &quot;neu&quot;");
    expect(() => mit("Mieter 🏠")).toThrow(/Begründung der Nutzungsänderung: Das Zeichen/);
  });

  it("meldet den Wechsel im Rahmen der Kleinunternehmer-Regelung bis 2024 als Wechsel nach § 15a Abs. 7 (E3007803)", () => {
    const ber15a = { ...keine, andereZurueck: 10_000, gruende: ["kleinunternehmer"] as const };
    const alt = xmlMit({ ...umsatz, ber15a }, 2024);
    expect([tag(alt, "E3007803"), tag(alt, "E3007804")]).toEqual(["X", undefined]);
    const neu = xmlMit({ ...umsatz, ber15a }, 2025);
    expect([tag(neu, "E3007803"), tag(neu, "E3007804")]).toEqual([undefined, "X"]);
  });
});
