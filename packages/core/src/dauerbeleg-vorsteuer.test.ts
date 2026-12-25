import { describe, expect, it } from "vitest";
import { dauerbelegKosten, erwarteteVorsteuer } from "./dauerbeleg-vorsteuer.ts";
import type { DauerbelegBetrag } from "./dauerbeleg.ts";
import { VOLLER_ABZUG } from "./vorsteuerabzug.ts";

const voll = () => VOLLER_ABZUG;
const ohne = () => 0;
const vorlage = (amounts: DauerbelegBetrag[], nachweis: { taxShown?: boolean; kleinbetrag?: boolean } = { taxShown: true }) => ({
  amounts,
  taxShown: nachweis.taxShown ?? false,
  kleinbetrag: nachweis.kleinbetrag ?? false,
});
const software: DauerbelegBetrag = { taxRate: 1900, net: 49_00, tax: 9_31, category: "software" };

describe("Kosten eines Dauerbelegs je Termin (#3887)", () => {
  it("mit Vorsteuerabzug netto, ohne brutto", () => {
    expect(dauerbelegKosten(vorlage([software]), voll)).toEqual({ betrieblich: 49_00, privat: 0 });
    expect(dauerbelegKosten(vorlage([software]), ohne)).toEqual({ betrieblich: 58_31, privat: 0 });
  });

  it("eine Kleinbetragsrechnung gibt Vorsteuer, ein Vertrag ohne Steuerausweis nicht", () => {
    expect(dauerbelegKosten(vorlage([software], { kleinbetrag: true }), voll).betrieblich).toBe(49_00);
    expect(dauerbelegKosten(vorlage([software], {}), voll).betrieblich).toBe(58_31);
  });

  it("der Privatanteil ist keine Ausgabe des Betriebs", () => {
    const telefon: DauerbelegBetrag[] = [
      { taxRate: 1900, net: 30_00, tax: 5_70, category: "telefon" },
      { taxRate: 1900, net: 10_00, tax: 1_90, category: "privatentnahme" },
    ];
    expect(dauerbelegKosten(vorlage(telefon), voll)).toEqual({ betrieblich: 30_00, privat: 11_90 });
    expect(dauerbelegKosten(vorlage(telefon), ohne)).toEqual({ betrieblich: 35_70, privat: 11_90 });
  });

  it("Einfuhrumsatzsteuer kostet nur ohne vollen Abzug", () => {
    const zoll: DauerbelegBetrag[] = [
      { taxRate: 0, net: 38_00, tax: 0, category: "einfuhrumsatzsteuer" },
      { taxRate: 0, net: 12_00, tax: 0, category: "porto" },
    ];
    expect(dauerbelegKosten(vorlage(zoll, {}), voll).betrieblich).toBe(12_00);
    expect(dauerbelegKosten(vorlage(zoll, {}), ohne).betrieblich).toBe(50_00);
  });

  it("Einfuhrumsatzsteuer mit Privatanteil gibt keine Vorsteuer", () => {
    const zoll: DauerbelegBetrag[] = [
      { taxRate: 0, net: 30_00, tax: 0, category: "einfuhrumsatzsteuer", key: "zoll" },
      { taxRate: 0, net: 8_00, tax: 0, category: "privatentnahme", parentKey: "zoll" },
    ];
    expect(dauerbelegKosten(vorlage(zoll, {}), voll)).toEqual({ betrieblich: 30_00, privat: 8_00 });
  });

  it("der Abzug gilt je Position, etwa bei Betrieben mit und ohne Vorsteuerabzug (#484)", () => {
    const zwei = vorlage([
      { ...software, kost1Id: "mit" },
      { ...software, kost1Id: "ohne" },
    ]);
    expect(erwarteteVorsteuer(zwei, (p) => (p.kost1Id === "ohne" ? 0 : VOLLER_ABZUG))).toBe(9_31);
  });
});
