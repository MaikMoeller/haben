import { describe, expect, it } from "vitest";
import { outgoingTaxIssues } from "./outgoing-tax-policy.ts";
import { outgoingTaxClassification, outgoingTaxDetailConflict, type OutgoingTaxDetails } from "./outgoing-tax.ts";
import { treatmentIssues } from "./treatment.ts";

const atPlace = (country: string, postalCode?: string): OutgoingTaxDetails => ({
  exemption: null,
  ancillary: null,
  assetDisposal: false,
  foreignPlace: { country, noForeignVat: true, ...(postalCode === undefined ? {} : { postalCode }) },
});

describe("Ausdrücklich erfasster tatsächlicher Leistungsort im Sondergebiet", () => {
  it("akzeptiert ausdrücklich angegebenes Helgoland ohne erkannte PLZ bei Ausfuhr und Drittland", () => {
    const facts = { rates: [0], sellerUstId: "DE123456789", buyerCountry: "DE", buyerPostalCode: "", buyerVatTerritory: "helgoland" as const };
    expect(treatmentIssues("ausfuhr", facts, "DE")).toEqual([]);
    expect(treatmentIssues("drittland", facts, "DE")).toEqual([]);
    expect(treatmentIssues("ausfuhr", { ...facts, buyerVatTerritory: undefined }, "DE")).not.toEqual([]);
  });

  it.each(["DE", "NL"])("verwendet bei Inland %s den bestätigten italienischen Luganer See ohne PLZ als tatsächlichen Drittlandsort", (inland) => {
    const foreignPlace = { country: "IT", noForeignVat: true, vatTerritory: "luganer-see" as const };
    const details = { ...atPlace("IT"), foreignPlace };
    const facts = { rates: [0], buyerCountry: inland, foreignPlace };
    expect(treatmentIssues("drittland", facts, inland)).toEqual([]);
    expect(treatmentIssues("drittland", { ...facts, foreignPlace: undefined }, inland)).not.toEqual([]);
    expect(outgoingTaxIssues("drittland", details, false, inland)).toEqual([]);
    expect(outgoingTaxIssues("reverse_charge", details, false, inland)).not.toEqual([]);
    expect(outgoingTaxIssues("drittland", { ...details, foreignPlace: { ...foreignPlace, noForeignVat: false } }, false, inland)).not.toEqual([]);
  });

  it("verlangt auch bei Regelbesteuerung die Bestätigung der geänderten Sondergebiets-PLZ", () => {
    const details = atPlace("ES", "38002");
    details.foreignPlace!.noForeignVat = false;
    expect(outgoingTaxIssues("drittland", details, false, "DE").join(" ")).toContain("bestätigen");
    details.foreignPlace!.noForeignVat = true;
    expect(outgoingTaxIssues("drittland", details, false, "DE")).toEqual([]);
    expect(outgoingTaxIssues("drittland", { ...details, foreignPlace: null }, false, "DE")).toEqual([]);
  });

  it("lässt den bestätigten tatsächlichen Leistungsort Helgoland auch für einen Kunden in Berlin zu", () => {
    const place = atPlace("DE", "27498").foreignPlace;
    const facts = { buyerCountry: "DE", buyerPostalCode: "10115", foreignPlace: place };
    expect(treatmentIssues("drittland", { rates: [0], ...facts }, "DE")).toEqual([]);
    expect(outgoingTaxIssues("drittland", atPlace("ES", "28001"), false, "DE")).not.toEqual([]);
  });

  it.each(["MC", "AT", "ES"])("öffnet die neue Drittland-Ausnahme für einen Berliner Kunden nicht beim tatsächlichen Gemeinschaftsgebiet %s", (country) => {
    expect(
      treatmentIssues("drittland", { rates: [0], buyerCountry: "DE", buyerPostalCode: "10115", foreignPlace: atPlace(country).foreignPlace }, "DE"),
    ).not.toEqual([]);
  });

  it.each([
    ["DE", "27498"],
    ["DE", "78266"],
    ["ES", "38001"],
    ["IT", "23041"],
    ["GR", "63086"],
  ])("erlaubt die bestätigte Drittlandleistung bei %s %s auch für KU", (country, postalCode) => {
    const details = atPlace(country, postalCode);
    expect(outgoingTaxIssues("drittland", details, true, "DE")).toEqual([]);
    expect(outgoingTaxClassification("drittland", details)).toEqual({ kind: "foreign", confirmed: true });
    expect(treatmentIssues("drittland", { rates: [0], buyerCountry: "DE", buyerPostalCode: "10115", foreignPlace: details.foreignPlace }, "DE")).toEqual([]);
  });

  it.each([
    ["DE", "10115"],
    ["ES", "28001"],
    ["IT", "20121"],
    ["GR", "10557"],
    ["AT", "38001"],
  ])("gibt Festland und abweichenden Leistungsort %s %s nicht für Drittland frei", (country, postalCode) => {
    expect(outgoingTaxIssues("drittland", atPlace(country, postalCode), true, "DE")).not.toEqual([]);
  });

  it.each(["reverse_charge", "eu_sonstige"] as const)(
    "behandelt den ausdrücklichen tatsächlichen Leistungsort Monaco auch bei %s als französisches Umsatzsteuergebiet",
    (treatment) => {
      expect(outgoingTaxIssues(treatment, atPlace("MC"), true, "DE")).toEqual([]);
      expect(outgoingTaxIssues(treatment, atPlace("MC"), false, "DE")).toEqual([]);
    },
  );

  it("lehnt den ausdrücklich erfassten tatsächlichen Ort Monaco als Drittland ab, ohne gespeicherte Daten umzuschreiben", () => {
    const details = atPlace("MC");
    const before = JSON.stringify(details);
    expect(outgoingTaxIssues("drittland", details, false, "DE")).not.toEqual([]);
    expect(outgoingTaxIssues("drittland", details, true, "DE")).not.toEqual([]);
    expect(outgoingTaxClassification("drittland", details)).toEqual({ kind: "foreign", confirmed: true });
    expect(JSON.stringify(details)).toBe(before);
  });

  it.each(["reverse_charge", "eu_sonstige"] as const)("lehnt den ausdrücklich bestätigten Leistungsort auf den Kanaren für %s ab", (treatment) => {
    expect(outgoingTaxIssues(treatment, atPlace("ES", "38002"), false, "DE")).not.toEqual([]);
    expect(outgoingTaxIssues(treatment, atPlace("ES", "38002"), true, "DE")).not.toEqual([]);
    expect(outgoingTaxIssues(treatment, atPlace("ES", "28001"), false, "DE")).toEqual([]);
  });

  it.each(["27498", "78266"])("öffnet allein aus Kundenland DE und Sondergebiets-PLZ %s keinen EU-Fall", (buyerPostalCode) => {
    const facts = {
      rates: [0],
      sellerUstId: "DE123456789",
      buyerUstId: "FR40303265045",
      buyerCountry: "DE",
      buyerPostalCode,
    };
    expect.soft(treatmentIssues("reverse_charge", facts, "DE")).toContain("Reverse Charge gilt nur für Kunden im EU-Ausland");
    expect.soft(treatmentIssues("ig_lieferung", facts, "DE")).toContain("Innergemeinschaftliche Lieferung nur an Kunden in einem anderen EU-Mitgliedstaat");
    expect(treatmentIssues("ausfuhr", facts, "DE")).toEqual([]);
    expect(treatmentIssues("drittland", facts, "DE")).toEqual([]);
  });

  it("belässt die übrigen alten Leistungsortdaten ohne neue PLZ unverändert", () => {
    for (const country of ["DE", "ES", "IT", "GR", "AT", "CH"]) {
      const details = atPlace(country);
      const before = JSON.stringify(details);
      expect(outgoingTaxClassification("drittland", details)).toEqual({ kind: "foreign", confirmed: country !== "DE" });
      expect(outgoingTaxIssues("drittland", details, true, "DE").length === 0).toBe(country === "CH");
      expect(JSON.stringify(details)).toBe(before);
    }
  });

  it("erkennt zwei ausdrücklich verschiedene tatsächliche Orte trotz desselben Landes", () => {
    expect(outgoingTaxDetailConflict("drittland", atPlace("ES", "38001"), atPlace("ES", "28001"))).toBe("foreignPlace");
    expect(outgoingTaxDetailConflict("drittland", atPlace("ES", "38001"), atPlace("ES", "38001"))).toBeNull();
    expect(outgoingTaxDetailConflict("drittland", atPlace("ES", "38001"), atPlace("ES"))).toBeNull();
  });

  it("gleicht ein anhand der PLZ erkanntes Gebiet mit einer manuellen Gebietsangabe ab", () => {
    const detected = atPlace("ES", "38001");
    const entered = { ...atPlace("ES"), foreignPlace: { country: "ES", vatTerritory: "ceuta", noForeignVat: true } } satisfies OutgoingTaxDetails;
    expect(outgoingTaxDetailConflict("drittland", detected, entered)).toBe("foreignPlace");
    expect(outgoingTaxDetailConflict("drittland", detected, { ...entered, foreignPlace: { ...entered.foreignPlace, vatTerritory: "kanaren" } })).toBeNull();
  });
});
