import { describe, it, expect } from "vitest";
import { ebilanzZuordnung } from "@haben/core";
import { buildEbilanzXml, ebilanzWerte, ebilanzKontensalden } from "./xbrl.ts";

const passiv = "bs.eqLiab.equity.subscribed.privateAccountSP";
const aktiv = "bs.ass.deficitNotCoveredByCapital.privateAccountSP";
function nachweis(xml: string, account: string) {
  const block = xml
    .match(/<de-gaap-ci:detailedInformation.accountBalances>[\s\S]*?<\/de-gaap-ci:detailedInformation.accountBalances>/g)
    ?.find((b) => b.includes(`>${account}</de-gaap-ci:detailedInformation.accountbalances.accountNumber>`));
  return {
    position: block?.match(/positionName[^>]*>de-gaap-ci:([^<]+)/)?.[1],
    betrag: block?.match(/accountbalances.amount[^>]*>([^<]+)/)?.[1],
    fehlend: block?.includes(">true</de-gaap-ci:detailedInformation.accountbalances.notPossible>"),
  };
}
for (const rf of ["einzelunternehmen", "ek"] as const)
  for (const taxonomie of ["6.9", "6.10"] as const)
    describe(`${rf}/${taxonomie}: unabhängige Vorzeichenprüfung`, () => {
      it.each([
        ["SKR03", "1200", "1600", "0881", "1890", "1800", "4900"],
        ["SKR04", "1800", "3300", "2011", "2180", "2100", "6300"],
      ] as const)("%s: negative, wechselnde und positive Kapitalstände", (kr, bank, schuld, kapital, einlage, entnahme, aufwand) => {
        // Je 50 EUR Einlage, 30 EUR Entnahme. Von Hand: -200+50-30-100=-280; 100+50-30-200=-80; 200+50-30-100=120.
        for (const [anfang, kosten, endbank, ziel, kapitalwert, einlagewert, entnahmewert] of [
          [-20000, 10000, 2000, aktiv, "200.00", "-50.00", "-30.00"],
          [10000, 20000, 22000, aktiv, "-100.00", "-50.00", "-30.00"],
          [20000, 10000, 42000, passiv, "200.00", "50.00", "30.00"],
        ] as const) {
          const { zuordnung } = ebilanzZuordnung(
            kr,
            [
              { account: bank, saldo: endbank },
              { account: schuld, saldo: -30000 },
              { account: kapital, saldo: -anfang },
              { account: einlage, saldo: -5000 },
              { account: entnahme, saldo: 3000 },
              { account: aufwand, saldo: kosten },
            ],
            true,
          );
          const xml = buildEbilanzXml({
            year: taxonomie === "6.9" ? 2026 : 2027,
            taxonomie,
            rechtsform: rf,
            einkunftsart: "gewerbe",
            steuernummer13: "5192050001265",
            firma: { name: "Prüfbetrieb", strasse: "Hafenallee 3", plz: "28217", ort: "Bremen" },
            werte: ebilanzWerte(zuordnung, taxonomie, true),
            konten: ebilanzKontensalden(zuordnung, () => "Vorhandenes Konto", taxonomie),
            bvv: { eigenkapitalVorjahr: anfang, ausschuettungen: 3000, einlagen: 5000 },
            anlagen: [],
            herstellerId: "12345",
            produktVersion: "0.0.0",
            test: true,
            erstellt: "2028-03-01",
          });
          expect(nachweis(xml, kapital)).toEqual({ position: `${ziel}.beginYear`, betrag: kapitalwert, fehlend: false });
          expect(nachweis(xml, einlage)).toEqual({ position: `${ziel}.incomeUseDeposits`, betrag: einlagewert, fehlend: false });
          expect(nachweis(xml, entnahme)).toEqual({ position: `${ziel}.incomeUseWithdrawals`, betrag: entnahmewert, fehlend: false });
        }
      });
    });
