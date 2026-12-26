import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ERechnungHinweis, eRechnungStufeAmBeleg } from "./-beleg-e-rechnung.tsx";

/* Wann der Hinweis „kann eine E-Rechnung nötig sein“ am Beleg steht (#4058); die Regel selbst prüft e-rechnung-pflicht.test.ts */

type Eingaben = Parameters<typeof eRechnungStufeAmBeleg>[0];
type Daten = Parameters<typeof eRechnungStufeAmBeleg>[1];

const ID = "00000000-0000-4000-8000-000000000001";
const eingaben = {
  locked: false,
  documentDate: "2027-03-15",
  serviceFrom: "",
  serviceTo: "",
  reverseCharge: null,
  parsed: [{ taxRate: 1900, net: 200_000, tax: 38_000 }],
  foreign: false,
  euroGross: null,
  belegBetrag: 238_000,
  abrechnung: null,
  supplierContactId: ID,
  supplierUstId: "",
} as unknown as Eingaben;
const lieferant = (patch: object = {}) => [
  { id: ID, name: "Bürobedarf Schmidt KG", land: "DE", plz: "93053", vatTerritory: null, eInvoiceExemption: null, ...patch },
];
const daten = {
  eRechnung: false,
  zustand: "pruefen",
  suppliers: lieferant(),
  belegLieferant: null,
  ausDauerbeleg: false,
  ausgang: false,
} as unknown as Daten;
const stufe = (f: object = {}, d: object = {}, inland = "DE") => eRechnungStufeAmBeleg({ ...eingaben, ...f }, { ...daten, ...d }, inland);

describe("Hinweis am Beleg: E-Rechnung kann nötig sein (#4058)", () => {
  it("steht am offenen Beleg und folgt Datum, Leistungszeitraum und Betrag im Formular", () => {
    expect(stufe()).toBe("umsatzgrenze");
    expect(stufe({ documentDate: "2028-01-20" })).toBe("ausnahmen");
    expect(stufe({ serviceTo: "2026-12-31" })).toBeNull();
    expect(stufe({ serviceFrom: "2026-12-31" })).toBeNull();
    expect(stufe({ belegBetrag: 25_000 })).toBeNull();
    expect(stufe({ belegBetrag: null })).toBeNull();
  });

  it("rechnet Fremdwährung in Euro", () => {
    expect(stufe({ foreign: true, belegBetrag: 26_000, euroGross: 24_000 })).toBeNull();
    expect(stufe({ foreign: true, belegBetrag: 24_000, euroGross: 26_000 })).toBe("umsatzgrenze");
  });

  it("misst eine Abrechnung über einen Zeitraum an den Kosten, nicht an der Nachzahlung oder dem Guthaben", () => {
    expect(stufe({ belegBetrag: 10_000, abrechnung: { kostensumme: 120_000 } })).toBe("umsatzgrenze");
    expect(stufe({ belegBetrag: -10_000, abrechnung: { kostensumme: 120_000 } })).toBe("umsatzgrenze");
    expect(stufe({ belegBetrag: 10_000, abrechnung: { kostensumme: 25_000 } })).toBeNull();
  });

  it("schweigt ohne ausgewiesene Steuer, auch wenn Haben sie bei § 13b selbst rechnet", () => {
    expect(stufe({ parsed: [{ taxRate: 0, net: 238_000, tax: 0 }] })).toBeNull();
    expect(stufe({ reverseCharge: "inland" })).toBeNull();
  });

  it("schweigt an E-Rechnungen, gebuchten und abgelegten Belegen, Vorlagen und Belegen aus einem Dauerbeleg", () => {
    expect(stufe({ locked: true })).toBeNull();
    expect(stufe({}, { eRechnung: true })).toBeNull();
    expect(stufe({}, { zustand: "abgelegt" })).toBeNull();
    expect(stufe({}, { zustand: "in_vorlage" })).toBeNull();
    expect(stufe({}, { ausDauerbeleg: true })).toBeNull();
  });

  it("schweigt an der erkannten eigenen Ausgangsrechnung und der erhaltenen Gutschrift, dort schickt niemand als Lieferant", () => {
    expect(stufe({}, { ausgang: true })).toBeNull();
  });

  it("liest Land und Vermerk am gewählten Kontakt, ohne Kontakt die USt-IdNr. am Beleg", () => {
    expect(stufe({}, { suppliers: lieferant({ land: "AT" }) })).toBeNull();
    expect(stufe({}, { suppliers: lieferant({ plz: "27498" }) })).toBeNull();
    expect(stufe({}, { suppliers: lieferant({ vatTerritory: "helgoland" }) })).toBeNull();
    expect(stufe({}, { suppliers: lieferant({ eInvoiceExemption: "uebergang_2027" }) })).toBeNull();
    // Archiviert steht er nicht mehr in der Auswahl
    expect(stufe({}, { suppliers: [], belegLieferant: lieferant({ land: "AT" })[0] })).toBeNull();
    expect(stufe({ supplierContactId: "anderer" }, { suppliers: [], belegLieferant: lieferant({ land: "AT" })[0] })).toBe("umsatzgrenze");
    expect(stufe({ documentDate: "2028-01-20" }, { suppliers: lieferant({ eInvoiceExemption: "uebergang_2027" }) })).toBe("ausnahmen");
    expect(stufe({ documentDate: "2028-01-20" }, { suppliers: lieferant({ eInvoiceExemption: "kleinunternehmer" }) })).toBeNull();
    expect(stufe({ supplierContactId: null, supplierUstId: " atu12345678" })).toBeNull();
    expect(stufe({ supplierContactId: null })).toBe("umsatzgrenze");
  });

  it("gilt nur in Deutschland, nicht in einem Fork für ein anderes Land", () => {
    expect(stufe({}, {}, "AT")).toBeNull();
  });

  it("nennt 2027 die Umsatzgrenze, ab 2028 nicht mehr, und beides nur als Möglichkeit", () => {
    const text = (s: "umsatzgrenze" | "ausnahmen" | null, vorsteuer = true, nurLesen = false) =>
      renderToStaticMarkup(createElement(ERechnungHinweis, { stufe: s, vorsteuer, nurLesen }));
    expect(text(null)).toBe("");
    expect(text("umsatzgrenze")).toContain("kann eine E-Rechnung nötig sein");
    expect(text("umsatzgrenze")).toContain("800.000\u00a0€");
    expect(text("ausnahmen")).toContain("kann eine E-Rechnung nötig sein");
    expect(text("ausnahmen")).not.toContain("800.000\u00a0€");
    // Ein Kleinunternehmer weist keine Steuer aus, an diesen Belegen ist er keine Erklärung (§ 34a UStDV)
    expect(text("ausnahmen")).not.toContain("Kleinunternehmer");
    expect(text("ausnahmen")).toContain("Vorsteuerabzug");
    expect(text("ausnahmen", false)).not.toContain("Vorsteuer");
    // Die Steuerberatung liest nur: ohne Aufforderung
    expect(text("umsatzgrenze", true, true)).toContain("kann eine E-Rechnung nötig sein");
    expect(text("umsatzgrenze", true, true)).not.toMatch(/Vermerke|Buchen/);
  });
});
