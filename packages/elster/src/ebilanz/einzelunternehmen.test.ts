import { describe, expect, it } from "vitest";
import { ebilanzZuordnung } from "@haben/core";
import { buildEbilanzXml, ebilanzPruefen, ebilanzWerte } from "./xbrl.ts";

describe.each(["6.9", "6.10"] as const)("E-Bilanz Einzelunternehmen, Taxonomie %s", (taxonomie) => {
  it("negatives Inhaberkapital steht als nicht gedeckter Verlust auf der Aktivseite", () => {
    const { zuordnung, fehlend } = ebilanzZuordnung(
      "SKR03",
      [
        { account: "1200", saldo: 10_000 },
        { account: "1600", saldo: -30_000 },
        { account: "0881", saldo: 10_000 },
        { account: "4900", saldo: 10_000 },
      ],
      true,
    );
    expect(fehlend).toEqual([]);
    const werte = ebilanzWerte(zuordnung, taxonomie, true);
    const summen = ebilanzPruefen({
      year: 2026,
      taxonomie,
      rechtsform: "einzelunternehmen",
      werte,
      anlagen: [],
      bvv: { eigenkapitalVorjahr: -10_000, ausschuettungen: 0, einlagen: 0 },
    });
    expect(summen.get("bs.ass.deficitNotCoveredByCapital.privateAccountSP")).toBe(20_000);
    expect(summen.get("bs.ass")).toBe(summen.get("bs.eqLiab"));
    expect(summen.get("BVV.profitLoss")).toBe(-10_000);
  });
  it("Privatkapital, BVV, steuerlicher Gewinn und Übergang passen zusammen", () => {
    const daten = {
      year: taxonomie === "6.9" ? 2026 : 2027,
      taxonomie,
      rechtsform: "einzelunternehmen" as const,
      einkunftsart: "selbstaendig" as const,
      werte: {
        "bs.ass.currAss.cashEquiv.bank": 140_000,
        "bs.eqLiab.equity.subscribed.privateAccountSP.beginYear": 100_000,
        "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseDeposits": 10_000,
        "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseWithdrawals": 20_000,
        "bs.eqLiab.equity.subscribed.privateAccountSP.netIncome": 50_000,
        "is.netIncome.regular.operatingTC.grossTradingProfit.totalOutput.netSales.grossSales.generalRateVAT": 50_000,
        "fpl.netIncome": 50_000,
        "fpl.additionDeductsTpl.fullValueYearChange": 10_000,
      },
      konten: [],
      anlagen: [],
      bvv: { eigenkapitalVorjahr: 100_000, einlagen: 10_000, ausschuettungen: 20_000 },
    };
    expect(ebilanzPruefen(daten).get("fpl")).toBe(60_000);
    const xml = buildEbilanzXml({
      ...daten,
      steuernummer13: "5192050001265",
      firma: { name: "Musterberatung", strasse: "Hafenallee 3", plz: "28217", ort: "Bremen" },
      herstellerId: "12345",
      produktVersion: "0.0.0",
      test: true,
      erstellt: "2028-03-01",
    });
    expect(xml).toContain("legalStatus.legalStatus.EUN");
    expect(xml).toContain("incomeClassification.selfEmployment");
    expect(xml).toContain("reportElements.SGE");
    expect(xml).not.toContain("legalStatus.legalStatus.GMBH");
    expect(xml).not.toContain("<de-gaap-ci:bs.eqLiab.equity.subscribed.corp ");
    expect(xml).toContain("<de-gaap-ci:fpl ");
  });
  it("lehnt Kapitalgesellschaftspositionen im Einzelunternehmer-Bericht ab", () => {
    expect(() =>
      ebilanzPruefen({
        year: 2026,
        taxonomie,
        rechtsform: "einzelunternehmen",
        werte: {
          "bs.ass.currAss.cashEquiv.bank": 100_000,
          "bs.eqLiab.equity.subscribed.corp": 100_000,
        },
        anlagen: [],
        bvv: { eigenkapitalVorjahr: 100_000, einlagen: 0, ausschuettungen: 0 },
      }),
    ).toThrow(/Rechtsform/);
  });
});
