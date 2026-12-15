import { describe, it, expect } from "vitest";
import { ebilanzZuordnung } from "@haben/core";
import { buildEbilanzXml, ebilanzWerte, ebilanzKontensalden } from "./xbrl.ts";

// § 5b Abs. 1 Satz 1 EStG: vorhandene Konten auch bei aktivischem Verlustausweis unverdichtet nachweisen.
describe.each(["6.9", "6.10"] as const)("Unabhängiger Kontennachweis bei negativem Kapital (%s)", (taxonomie) => {
  it.each([
    ["SKR03", "1200", "1600", "0881", "4900"],
    ["SKR04", "1800", "3300", "2011", "6300"],
  ] as const)("%s: verliert das vorhandene Kapitalkonto nicht bei der Aktivumbuchung", (kr, bank, verbindlich, kapital, aufwand) => {
    // Anfangskapital -200 EUR, 100 EUR Aufwand auf Ziel: 100 EUR Bank - 400 EUR Schuld = -300 EUR Endkapital.
    const { zuordnung } = ebilanzZuordnung(
      kr,
      [
        { account: bank, saldo: 10000 },
        { account: verbindlich, saldo: -40000 },
        { account: kapital, saldo: 20000 },
        { account: aufwand, saldo: 10000 },
      ],
      true,
    );
    const xml = buildEbilanzXml({
      year: taxonomie === "6.9" ? 2026 : 2027,
      taxonomie,
      rechtsform: "einzelunternehmen",
      einkunftsart: "gewerbe",
      steuernummer13: "5192050001265",
      firma: { name: "Prüfbetrieb", strasse: "Hafenallee 3", plz: "28217", ort: "Bremen" },
      werte: ebilanzWerte(zuordnung, taxonomie, true),
      konten: ebilanzKontensalden(zuordnung, () => "Vorhandenes Konto", taxonomie),
      bvv: { eigenkapitalVorjahr: -20000, ausschuettungen: 0, einlagen: 0 },
      anlagen: [],
      herstellerId: "12345",
      produktVersion: "0.0.0",
      test: true,
      erstellt: "2028-03-01",
    });
    const konten = [
      ...xml.matchAll(
        /<de-gaap-ci:detailedInformation\.accountbalances\.accountNumber contextRef="D-AKTJAHR">(\d+)<\/de-gaap-ci:detailedInformation\.accountbalances\.accountNumber>/g,
      ),
    ].map((m) => m[1]);
    expect(konten).toContain(kapital);
  });
});
