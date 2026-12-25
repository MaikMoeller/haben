import { describe, expect, it } from "vitest";
import { type EingangsrechnungOhneFormat, eRechnungHinweis } from "./e-rechnung-pflicht.ts";

/** Das Beispiel aus #4058: 2.380,00 € von einem inländischen Lieferanten als einfaches PDF im März 2027 */
const beleg: EingangsrechnungOhneFormat = {
  belegdatum: "2027-03-15",
  leistungVon: null,
  leistungBis: null,
  brutto: 238_000,
  steuerAusgewiesen: true,
  lieferant: { land: "DE", plz: "93053", vatTerritory: null, ustId: "", eInvoiceExemption: null },
};
const lieferant = (patch: Partial<EingangsrechnungOhneFormat["lieferant"]>) => ({ ...beleg, lieferant: { ...beleg.lieferant, ...patch } });

describe("Kann für eine Eingangsrechnung eine E-Rechnung nötig sein? (§ 14 Abs. 2, § 27 Abs. 38 UStG, #4058)", () => {
  it("nennt 2027 die Umsatzgrenze der Übergangsregel, ab 2028 nur noch die Ausnahmen", () => {
    expect(eRechnungHinweis(beleg)).toBe("umsatzgrenze");
    expect(eRechnungHinweis({ ...beleg, belegdatum: "2028-01-20" })).toBe("ausnahmen");
  });

  it.each([
    ["Rechnung und Leistung am 31.12.2026", "2026-12-31", null, null],
    ["Leistung 2026, Rechnung 2027 (BMF, Frage 11: bis 30.6.2027)", "2027-01-10", "2026-12-31", null],
    ["Leistungszeitraum endet 2026", "2027-01-10", "2026-12-01", "2026-12-31"],
    // BMF-Schreiben vom 15.10.2026, Rn. 2: vor dem Stichtag erteilte Voraus- und Anzahlungsrechnungen
    ["Vorausrechnung 2026 für eine Leistung 2027", "2026-12-15", "2027-02-01", null],
  ])("schweigt: %s", (_, belegdatum, leistungVon, leistungBis) => {
    expect(eRechnungHinweis({ ...beleg, belegdatum, leistungVon, leistungBis })).toBeNull();
  });

  it.each([
    ["Rechnung und Leistung am 1.1.2027", "2027-01-01", null, null, "umsatzgrenze"],
    ["Leistungszeitraum endet 2027", "2027-01-10", "2026-12-15", "2027-01-05", "umsatzgrenze"],
    ["Rechnung und Leistung am 31.12.2027", "2027-12-31", null, null, "umsatzgrenze"],
    ["Rechnung und Leistung am 1.1.2028", "2028-01-01", null, null, "ausnahmen"],
    // § 27 Abs. 38 Nr. 2: auch für Umsätze 2027 nur, was bis zum 31.12.2027 übermittelt ist
    ["Leistung 2027, Rechnung 2028", "2028-01-10", "2027-12-31", null, "ausnahmen"],
    ["Vorausrechnung 2027 für eine Leistung 2028", "2027-12-15", "2028-02-01", null, "umsatzgrenze"],
  ])("weist hin: %s", (_, belegdatum, leistungVon, leistungBis, stufe) => {
    expect(eRechnungHinweis({ ...beleg, belegdatum, leistungVon, leistungBis })).toBe(stufe);
  });

  it("schweigt ohne Belegdatum, bis 250 € brutto (§ 33 UStDV), bei Gutschriften und ohne ausgewiesene Steuer", () => {
    expect(eRechnungHinweis({ ...beleg, belegdatum: "" })).toBeNull();
    expect(eRechnungHinweis({ ...beleg, brutto: null })).toBeNull();
    expect(eRechnungHinweis({ ...beleg, brutto: 25_000 })).toBeNull();
    expect(eRechnungHinweis({ ...beleg, brutto: 25_001 })).toBe("umsatzgrenze");
    expect(eRechnungHinweis({ ...beleg, brutto: -238_000 })).toBeNull();
    expect(eRechnungHinweis({ ...beleg, steuerAusgewiesen: false })).toBeNull();
  });

  it("schweigt bei ausländischen Lieferanten; ohne Kontakt entscheidet die USt-IdNr.", () => {
    expect(eRechnungHinweis(lieferant({ land: "AT" }))).toBeNull();
    // Helgoland und Büsingen sind kein Inland (§ 1 Abs. 2 UStG)
    expect(eRechnungHinweis(lieferant({ vatTerritory: "helgoland" }))).toBeNull();
    // Auch ohne bestätigtes Gebiet, an der PLZ
    expect(eRechnungHinweis(lieferant({ plz: "27498" }))).toBeNull();
    expect(eRechnungHinweis(lieferant({ plz: "78266" }))).toBeNull();
    expect(eRechnungHinweis(lieferant({ land: null, ustId: "ATU12345678" }))).toBeNull();
    expect(eRechnungHinweis(lieferant({ land: null, ustId: "DE123456789" }))).toBe("umsatzgrenze");
    expect(eRechnungHinweis(lieferant({ land: null }))).toBe("umsatzgrenze");
    // Ausländische Firma mit Betriebsstätte in Deutschland: Das Land des Kontakts geht vor
    expect(eRechnungHinweis(lieferant({ ustId: "ATU12345678" }))).toBe("umsatzgrenze");
  });

  it("schweigt mit dem Vermerk „darf 2027 noch Papier oder einfaches PDF schicken“ nur bis Ende 2027", () => {
    const klein = lieferant({ eInvoiceExemption: "uebergang_2027" });
    expect(eRechnungHinweis(klein)).toBeNull();
    expect(eRechnungHinweis({ ...klein, belegdatum: "2027-12-31" })).toBeNull();
    expect(eRechnungHinweis({ ...klein, belegdatum: "2027-12-15", leistungVon: "2028-02-01" })).toBeNull();
    expect(eRechnungHinweis({ ...klein, belegdatum: "2028-01-01" })).toBe("ausnahmen");
    expect(eRechnungHinweis({ ...klein, belegdatum: "2028-01-10", leistungVon: "2027-12-31" })).toBe("ausnahmen");
  });

  it("schweigt mit dem Vermerk „Kleinunternehmer“ auch ab 2028 (§ 34a UStDV)", () => {
    const klein = lieferant({ eInvoiceExemption: "kleinunternehmer" });
    expect(eRechnungHinweis(klein)).toBeNull();
    expect(eRechnungHinweis({ ...klein, belegdatum: "2028-01-20" })).toBeNull();
  });
});
