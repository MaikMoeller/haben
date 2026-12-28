import { describe, expect, it } from "vitest";
import { kostenartOf } from "./bwa-kostenart.ts";
import { darlehenZinskonto } from "./darlehen.ts";
import { directPosting } from "./direktbuchung.ts";
import { ebilanzPosition } from "./ebilanz.ts";
import { resolveOwnAccount } from "./elternkonto.ts";
import { ERTRAG_ELTERN } from "./ertragskonten.ts";
import { privatSeite } from "./gbr.ts";
import { hinzurechnungArt } from "./gewerbesteuer.ts";
import { postenOf } from "./hgb.ts";
import { euerZuordnung } from "./journal-euer.ts";
import { isPrivateAccount } from "./manual.ts";
import { heuteBebuchteKonten, OWN_ACCOUNT_PARENTS, ownAccountNumberProblem, ownAccountNumberReserved, ownAccountProblem } from "./own-accounts.ts";
import { ACCOUNTS, EXPENSE_CATEGORIES, type Kontenrahmen } from "./posting.ts";
import {
  ZINS_PRIVAT_ELTERN,
  type ZinsPrivatEltern,
  zinsElternDesDarlehens,
  zinsPrivatEltern,
  zinsPrivatElternDerBuchung,
  zinsPrivatNummern,
} from "./zins-privatkonten.ts";

/* Eigene Zins- und Privatkonten (#3593): Elternkonto, Nummern nach dem DATEV-Kontenrahmen und wo sie gewählt werden. */

const KR: Kontenrahmen[] = ["SKR03", "SKR04"];
const ELTERN = Object.keys(ZINS_PRIVAT_ELTERN) as ZinsPrivatEltern[];
const problem = (kontenrahmen: Kontenrahmen, account: string, parentCategory: ZinsPrivatEltern) =>
  ownAccountProblem({ kontenrahmen, account, name: "Hausbank", parentCategory });

/** Posten der Bilanz bzw. GuV, Zeile der EÜR und Position der E-Bilanz */
const ZINSAUFWAND = ["sonstigeAufwendungen", "schuldzinsen", "is.netIncome.regular.fin.netInterest.expenses.regularInterest.other"];
const WERTUNG: Record<ZinsPrivatEltern, readonly (string | null)[]> = {
  zinsenKurzfristig: ZINSAUFWAND,
  zinsenLangfristig: ZINSAUFWAND,
  zinsertraege: ["sonstigeErtraege", "einnahmenSteuerfrei", "is.netIncome.regular.fin.netInterest.income.other"],
  privatentnahmen: ["passiva.A", null, null],
  privateinlagen: ["passiva.A", null, null],
};

it("die Schlüssel sind eindeutig und als Elternkategorie zugelassen", () => {
  expect(ELTERN.filter((eltern) => Object.hasOwn(EXPENSE_CATEGORIES, eltern) || Object.hasOwn(ERTRAG_ELTERN, eltern))).toEqual([]);
  expect(OWN_ACCOUNT_PARENTS).toEqual(expect.arrayContaining(ELTERN));
});

describe.each(KR)("Elternkonten (%s)", (kr) => {
  it.each(ELTERN)("%s: jede Nummer ist frei und zählt in HGB, BWA, EÜR, E-Bilanz und Gewerbesteuer wie das Elternkonto", (eltern) => {
    const konto = ZINS_PRIVAT_ELTERN[eltern][kr];
    for (const nummer of zinsPrivatNummern(kr, eltern)) {
      expect(heuteBebuchteKonten(kr).has(nummer) && !["2100", "2118", "7300", "7318"].includes(nummer), nummer).toBe(false);
      expect(problem(kr, nummer, eltern), nummer).toBeNull();
      expect(ownAccountNumberReserved(kr, nummer, eltern), nummer).toBe(false);
      expect(kostenartOf(kr, nummer), nummer).toBe(kostenartOf(kr, konto));
      expect(hinzurechnungArt(kr, nummer), nummer).toBe(hinzurechnungArt(kr, konto));
      expect(isPrivateAccount(kr, nummer), nummer).toBe(isPrivateAccount(kr, konto));
      expect(privatSeite(kr, nummer), nummer).toBe(privatSeite(kr, konto));
      const aufgeloest = resolveOwnAccount(kr, nummer, new Map([[nummer, eltern]]));
      expect([postenOf(kr, aufgeloest), euerZuordnung(kr, aufgeloest), ebilanzPosition(kr, aufgeloest, 1)], nummer).toEqual(WERTUNG[eltern]);
    }
  });

  it("das eingebaute Konto selbst ist belegt", () => {
    for (const eltern of ELTERN)
      expect(problem(kr, ZINS_PRIVAT_ELTERN[eltern][kr], eltern)).toBe(`Das Konto ${ZINS_PRIVAT_ELTERN[eltern][kr]} ist in Haben schon belegt.`);
  });
});

describe("Nummern nach dem DATEV-Kontenrahmen", () => {
  it.each([
    ["SKR03", "2126", "zinsenLangfristig", "Zinsen Anlagevermögen"],
    ["SKR03", "2125", "zinsenLangfristig", "Zinsen für Gebäude"],
    ["SKR04", "7325", "zinsenLangfristig", "Zinsen für Gebäude"],
    ["SKR03", "2119", "zinsenKurzfristig", "verbundene Unternehmen"],
    ["SKR04", "7316", "zinsenKurzfristig", "Gesellschafterdarlehen"],
    ["SKR03", "2653", "zinsertraege", "steuerfrei nach § 4 Abs. 5b EStG"],
    ["SKR04", "7105", "zinsertraege", "§ 233a AO"],
    ["SKR03", "1810", "privatentnahmen", "Privatsteuern"],
    ["SKR03", "1891", "privatentnahmen", "Einlage"],
    ["SKR04", "2130", "privatentnahmen", "unentgeltliche Wertabgaben"],
    ["SKR04", "2101", "privateinlagen", "Entnahme"],
    ["SKR04", "2200", "privateinlagen", "Sonderausgaben"],
  ] as const)("%s: %s geht nicht unter %s (%s)", (kr, nummer, eltern, _grund) => {
    expect(problem(kr, nummer, eltern)).not.toBeNull();
  });

  it("nennt die passenden Nummern", () => {
    expect(problem("SKR03", "1830", "privatentnahmen")).toBe(
      "Unter „Privatentnahmen“ passen im SKR03 nur die Nummern 1801 bis 1809. Andere legt DATEV anders aus.",
    );
    expect(problem("SKR04", "7330", "zinsenLangfristig")).toBe(
      "Unter „Zinsen für langfristige Verbindlichkeiten“ passen im SKR04 nur die Nummern 7300 bis 7301 und 7321 bis 7322. Andere legt DATEV anders aus.",
    );
  });

  it("ohne Elternkategorie lehnt nur ab, was nirgends passt", () => {
    const ohne = (account: string) => ownAccountNumberProblem({ kontenrahmen: "SKR03", account, parentCategory: null });
    for (const nummer of ["1801", "1891", "2121", "2100", "2651"]) expect(ohne(nummer), nummer).toBeNull();
    expect(ohne("3999")).toMatch(/^Im SKR03 liegen Aufwandskonten von 4000 bis 4999 und Ertragskonten von 8000 bis 8999/);
  });
});

describe("wo es ein eigenes Konto gibt", () => {
  it("Privatkonten nur im Einzelunternehmen", () => {
    expect(zinsPrivatEltern("einzelunternehmen")).toEqual(ELTERN);
    expect(zinsPrivatEltern("ek")).toEqual(ELTERN);
    for (const rechtsform of ["gbr", "gmbh", "ug"] as const)
      expect(zinsPrivatEltern(rechtsform)).toEqual(["zinsenKurzfristig", "zinsenLangfristig", "zinsertraege"]);
  });

  it.each(KR)("Darlehen: dasselbe Konto wie die Buchung der Zinsen (%s)", (kr) => {
    for (const laufzeit of ["ohne", "bis1", "bis5", "ueber5"] as const) {
      const darlehen = { geber: "bank", laufzeit, zweck: "betrieb" } as const;
      expect(ZINS_PRIVAT_ELTERN[zinsElternDesDarlehens(darlehen)!][kr]).toBe(darlehenZinskonto(darlehen, kr));
    }
    expect(zinsElternDesDarlehens({ geber: "bank", laufzeit: "bis5", zweck: "anlagevermoegen" })).toBeNull();
  });

  it.each(KR)("Bank: dasselbe Konto wie die direkte Buchung (%s)", (kr) => {
    for (const [kind, amount] of [
      ["privat", -100],
      ["privat", 100],
      ["zinsertrag", 100],
      ["verzugszinsGezahlt", -100],
    ] as const) {
      const eltern = zinsPrivatElternDerBuchung(kind, amount, "einzelunternehmen")!;
      const gegenkonto = directPosting(kind, amount, kr, "einzelunternehmen").find((l) => l.account !== ACCOUNTS[kr].bank);
      expect(ZINS_PRIVAT_ELTERN[eltern][kr]).toBe(gegenkonto?.account);
    }
    expect(zinsPrivatElternDerBuchung("privat", -100, "gbr")).toBeNull();
    expect(zinsPrivatElternDerBuchung("privat", -100, "gmbh")).toBeNull();
    expect(zinsPrivatElternDerBuchung("gebuehren", -100, "einzelunternehmen")).toBeNull();
  });
});
