import { describe, expect, it } from "vitest";
import { outgoingTaxIssues } from "./outgoing-tax-policy.ts";
import type { OutgoingTaxDetails } from "./outgoing-tax.ts";

const details = (change: Partial<OutgoingTaxDetails> = {}): OutgoingTaxDetails => ({
  exemption: null,
  ancillary: null,
  foreignPlace: null,
  assetDisposal: false,
  ...change,
});

describe("Gemeinsame Regeln für Ausgangsbelege", () => {
  it.each([{ number: "14", letter: "a" }, { number: "21" }])("erlaubt die bestätigte eigene KU-Befreiung %j", (exemption) => {
    expect(outgoingTaxIssues("steuerfrei", details({ exemption }), true, "DE")).toEqual([]);
  });

  it("deutet den ungeklärten KU-Bestand nicht in eine eigene Befreiung um", () => {
    expect(outgoingTaxIssues("steuerfrei", null, true, "DE").join(" ")).toContain("Vorschrift");
    expect(outgoingTaxIssues("kleinunternehmer", null, true, "DE")).toEqual([]);
    expect(outgoingTaxIssues("steuerfrei", null, false, "DE")).toEqual([]);
  });

  it.each(["regulaer", "ig_lieferung", "ausfuhr"] as const)("gibt %s für KU nicht pauschal frei", (treatment) => {
    expect(outgoingTaxIssues(treatment, null, true, "DE").join(" ")).toContain("Als Kleinunternehmer");
  });

  // #1934: § 13b erfasst nur steuerpflichtige Umsätze; die eines Kleinunternehmers sind steuerfrei (§ 19 Abs. 1 UStG)
  it("lässt als Kleinunternehmer keine Bauleistung nach § 13b zu", () => {
    expect(outgoingTaxIssues("bauleistung_13b", null, true, "DE")).toEqual([
      "Als Kleinunternehmer gibt es keine Bauleistung nach § 13b: deine Umsätze sind steuerfrei (§ 19 Abs. 1 UStG); bitte § 19 wählen",
    ]);
    expect(outgoingTaxIssues("bauleistung_13b", null, false, "DE")).toEqual([]);
  });

  it("lässt ohne KU-Einstellung weiterhin keine §-19-Rechnung zu", () => {
    expect(outgoingTaxIssues("kleinunternehmer", null, false, "DE")).not.toEqual([]);
  });

  it.each(["DE", "CH", "XX"])("ersetzt beim neuen EU-Fall den geklärten Leistungsort nicht durch %s", (country) => {
    expect(outgoingTaxIssues("eu_sonstige", details({ foreignPlace: { country, noForeignVat: true } }), true, "DE")).not.toEqual([]);
  });

  it("braucht für den neuen EU-Fall den Ort und die geklärte ausländische Behandlung", () => {
    expect(outgoingTaxIssues("eu_sonstige", null, false, "DE")).not.toEqual([]);
    expect(outgoingTaxIssues("eu_sonstige", details({ foreignPlace: { country: "AT", noForeignVat: false } }), false, "DE")).not.toEqual([]);
    expect(outgoingTaxIssues("eu_sonstige", details({ foreignPlace: { country: "AT", noForeignVat: true } }), true, "DE")).toEqual([]);
  });

  it.each(["reverse_charge", "drittland"] as const)("bestätigt den KU-Leistungsort bei %s nicht aus dem Kundensitz", (treatment) => {
    expect(outgoingTaxIssues(treatment, null, true, "DE")).not.toEqual([]);
    expect(
      outgoingTaxIssues(treatment, details({ foreignPlace: { country: treatment === "drittland" ? "CH" : "AT", noForeignVat: true } }), true, "DE"),
    ).toEqual([]);
    expect(outgoingTaxIssues(treatment, null, false, "DE")).toEqual([]);
  });

  it.each([
    ["reverse_charge", "CH"],
    ["drittland", "AT"],
    ["reverse_charge", "DE"],
  ] as const)("erkennt den Widerspruch zwischen %s und Leistungsort %s", (treatment, country) => {
    expect(outgoingTaxIssues(treatment, details({ foreignPlace: { country, noForeignVat: true } }), false, "DE").join(" ")).toContain("Leistungsort");
  });
});

describe("Nicht steuerbarer Schadensersatz", () => {
  it("erlaubt die Behandlung mit und ohne Kleinunternehmerstatus ohne Ortsangaben", () => {
    expect(outgoingTaxIssues("nicht_steuerbar", null, false, "DE")).toEqual([]);
    expect(outgoingTaxIssues("nicht_steuerbar", null, true, "DE")).toEqual([]);
  });

  it("verlangt eine eigene Behandlung statt Anlagenverkauf", () => {
    expect(outgoingTaxIssues("nicht_steuerbar", details({ assetDisposal: true }), false, "DE")).toEqual([
      "Nicht steuerbarer Schadensersatz oder Mahnkosten können nicht zugleich als Anlagenverkauf erfasst werden; setze „Verkauf aus dem Anlagevermögen“ auf „Nein“",
    ]);
  });
});

// #2014: Umsätze, die vor dem Übergang zur Regelbesteuerung ausgeführt wurden, fallen unter § 19 Abs. 1 UStG, auch wenn
// die Rechnung danach geschrieben wird (Abschn. 19.7 Abs. 1 Satz 1 UStAE, BMF-Schreiben vom 18.03.2025)
describe("§ 19 nach dem Wechsel zur Regelbesteuerung", () => {
  it("lässt § 19 zu, wenn die Firma am Leistungstag Kleinunternehmer war", () => {
    expect(outgoingTaxIssues("kleinunternehmer", null, false, "DE", true)).toEqual([]);
  });

  it("lässt daneben die Regelbesteuerung zu (Abs. 1 Satz 2: Grenze im laufenden Jahr überschritten)", () => {
    expect(outgoingTaxIssues("regulaer", null, false, "DE", true)).toEqual([]);
  });

  it("lehnt § 19 für eine Leistung nach dem Wechsel ab und nennt die Regel", () => {
    expect(outgoingTaxIssues("kleinunternehmer", null, false, "DE", false)).toEqual([
      "Die Kleinunternehmerregelung ist nicht eingeschaltet und gilt nur für Leistungen aus einem Jahr vor Beginn der Regelbesteuerung; bitte eine andere Behandlung wählen",
    ]);
  });

  it("ohne Leistungstag (Angebot, Auftragsbestätigung) wie bisher nach dem heutigen Stand", () => {
    expect(outgoingTaxIssues("kleinunternehmer", null, false, "DE").join(" ")).toContain("in den Einstellungen nicht eingeschaltet");
  });
});

// #2938: Umsätze vor dem Übergang zu § 19 unterliegen der Regelbesteuerung, auch wenn die Rechnung danach kommt
// (Abschn. 19.7 Abs. 5 Satz 1 UStAE, BMF-Schreiben vom 18.03.2025)
describe("Leistung vor dem Wechsel zum Kleinunternehmer", () => {
  it.each(["regulaer", "ig_lieferung", "ausfuhr", "bauleistung_13b", "steuerfrei_vorsteuer"] as const)("lässt %s zu", (treatment) => {
    expect(outgoingTaxIssues(treatment, null, true, "DE", false)).toEqual([]);
  });

  it("lehnt § 19 ab und nennt den Grund", () => {
    expect(outgoingTaxIssues("kleinunternehmer", null, true, "DE", false)).toEqual([
      "Die Leistung stammt aus einem Jahr vor deinem Wechsel zum Kleinunternehmer und unterliegt der Regelbesteuerung; bitte eine andere Behandlung wählen",
    ]);
  });

  it("eine Leistung nach dem Wechsel weiter nur als Kleinunternehmer", () => {
    expect(outgoingTaxIssues("regulaer", null, true, "DE", true).join(" ")).toContain("Als Kleinunternehmer");
    expect(outgoingTaxIssues("kleinunternehmer", null, true, "DE", true)).toEqual([]);
  });
});
