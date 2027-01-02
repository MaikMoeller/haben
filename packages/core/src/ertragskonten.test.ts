import { describe, expect, it } from "vitest";
import { kostenartOf } from "./bwa-kostenart.ts";
import { ebilanzPosition } from "./ebilanz.ts";
import { ERTRAG_ELTERN, type ErtragEltern, ertragElternDerRechnung, ertragNummern } from "./ertragskonten.ts";
import { direktElternkategorie, kategorieFehler, kategoriePosting, kategorieVorschlag, type KategorieAngabe } from "./direkt-kategorie.ts";
import { kategorieAnzeige } from "./direkt-kategorie-anzeige.ts";
import { postenOf } from "./hgb.ts";
import { totalsFromTaxes } from "./invoice.ts";
import { euerZuordnung } from "./journal-euer.ts";
import { ownAccountNumberProblem, ownAccountProblem, reservedAccountNumbers } from "./own-accounts.ts";
import { resolveOwnAccount } from "./elternkonto.ts";
import { ACCOUNTS, EXPENSE_CATEGORIES, invoicePosting, type Kontenrahmen } from "./posting.ts";

/* Eigene Erlöskonten (#1281): Elternkonto, Nummern nach dem DATEV-Kontenrahmen und die Buchung einer Rechnung darauf. */

const KR: Kontenrahmen[] = ["SKR03", "SKR04"];
const ELTERN = Object.keys(ERTRAG_ELTERN) as ErtragEltern[];
const problem = (kontenrahmen: Kontenrahmen, account: string, parentCategory: ErtragEltern) =>
  ownAccountProblem({ kontenrahmen, account, name: "Workshops", parentCategory });

describe.each(KR)("Elternkonten (%s)", (kr) => {
  it("teilen keinen Schlüssel mit den Ausgabekategorien", () => {
    expect(ELTERN.filter((eltern) => Object.hasOwn(EXPENSE_CATEGORIES, eltern))).toEqual([]);
  });

  it("sind die Konten, auf die Haben ohne eigenes Konto bucht", () => {
    const a = ACCOUNTS[kr];
    expect(ELTERN.map((eltern) => ERTRAG_ELTERN[eltern][kr])).toEqual([
      a.erloese[1900],
      a.erloese[700],
      a.erloeseSonder.steuerfrei,
      a.erloeseSonder.kleinunternehmer,
      a.sonstigeErtraege,
    ]);
  });

  it.each(ELTERN)("%s: jede angebotene Nummer ist frei und zählt in HGB, BWA, EÜR und E-Bilanz wie das Elternkonto", (eltern) => {
    const konto = ERTRAG_ELTERN[eltern][kr];
    const nummern = ertragNummern(kr, eltern);
    expect(nummern.length).toBeGreaterThan(1);
    for (const nummer of nummern) {
      expect(reservedAccountNumbers(kr).has(nummer), nummer).toBe(false);
      expect(problem(kr, nummer, eltern), nummer).toBeNull();
      expect(postenOf(kr, nummer), nummer).toBe(postenOf(kr, konto));
      expect(kostenartOf(kr, nummer), nummer).toBe(kostenartOf(kr, konto));
      const aufgeloest = resolveOwnAccount(kr, nummer, new Map([[nummer, eltern]]));
      expect(aufgeloest).toBe(konto);
      expect(euerZuordnung(kr, aufgeloest)).toBe(euerZuordnung(kr, konto));
      expect(ebilanzPosition(kr, aufgeloest, -1)).toBe(ebilanzPosition(kr, konto, -1));
    }
  });
});

describe("Nummern nach dem DATEV-Kontenrahmen", () => {
  it.each([
    ["SKR03", "8410", "erloese19"],
    ["SKR04", "4410", "erloese19"],
    ["SKR03", "8301", "erloese7"],
    ["SKR04", "4301", "erloese7"],
    ["SKR03", "8050", "erloeseKleinunternehmer"],
    ["SKR04", "4050", "erloeseKleinunternehmer"],
    ["SKR03", "8105", "erloeseSteuerfrei"],
    ["SKR04", "4105", "erloeseSteuerfrei"],
    ["SKR03", "8605", "sonstigeErtraege"],
    ["SKR04", "4835", "sonstigeErtraege"],
  ] as const)("%s: %s geht unter %s", (kr, nummer, eltern) => {
    expect(problem(kr, nummer, eltern)).toBeNull();
  });

  it.each([
    ["SKR03", "8410", "erloese7", "Automatik 19 %"],
    ["SKR04", "4410", "erloese7", "Automatik 19 %"],
    ["SKR03", "8301", "erloese19", "Automatik 7 %"],
    ["SKR03", "8105", "erloese19", "steuerfrei"],
    ["SKR03", "8050", "erloeseSteuerfrei", "ohne Kennzahl 48"],
    ["SKR03", "8050", "erloese19", "ohne Kennzahl 81"],
    ["SKR04", "4050", "erloese7", "ohne Kennzahl 86"],
    ["SKR03", "8606", "sonstigeErtraege", "verbundene Unternehmen"],
    ["SKR04", "4832", "sonstigeErtraege", "verbundene Unternehmen"],
    ["SKR04", "4853", "sonstigeErtraege", "erbt G und K von 4852"],
    ["SKR03", "8420", "erloese19", "reserviert"],
    ["SKR04", "4420", "erloese19", "reserviert"],
    ["SKR03", "8720", "erloese19", "Erlösschmälerung"],
    ["SKR03", "8640", "sonstigeErtraege", "Automatik 19 %"],
    ["SKR03", "8649", "sonstigeErtraege", "Automatik 16 %"],
    ["SKR04", "4834", "sonstigeErtraege", "Automatik 16 %"],
    ["SKR04", "4836", "sonstigeErtraege", "Automatik 19 %"],
    ["SKR04", "4801", "sonstigeErtraege", "Bestandsveränderung"],
    ["SKR04", "4825", "sonstigeErtraege", "Eigenleistung"],
    ["SKR03", "8410", "sonstigeErtraege", "Umsatzerlös"],
    ["SKR03", "8605", "erloese19", "sonstiger Ertrag"],
  ] as const)("%s: %s geht nicht unter %s (%s)", (kr, nummer, eltern, _grund) => {
    expect(problem(kr, nummer, eltern)).toMatch(/^Unter „.*“ passen im SKR0[34] nur die Nummern /);
  });

  it("nennt die passenden Bereiche und lehnt Aufwand unter Erträgen und Erträge unter Aufwand ab", () => {
    expect(problem("SKR04", "4836", "sonstigeErtraege")).toBe(
      "Unter „Sonstige betriebliche Erträge“ passen im SKR04 nur die Nummern 4831 und 4835. Andere legt DATEV anders aus.",
    );
    expect(problem("SKR03", "4999", "erloese19")).toMatch(/passen im SKR03 nur/);
    expect(ownAccountProblem({ kontenrahmen: "SKR03", account: "8410", name: "Software", parentCategory: "software" })).toMatch(/4000 bis 4999/);
  });

  it("nimmt ohne Elternkonto beide Klassen, aber keine andere und keine belegte Nummer", () => {
    const ohne = (kontenrahmen: Kontenrahmen, account: string) => ownAccountNumberProblem({ kontenrahmen, account, parentCategory: null });
    expect(ohne("SKR03", "8410")).toBeNull();
    expect(ohne("SKR04", "4410")).toBeNull();
    expect(ohne("SKR03", "8400")).toMatch(/belegt/);
    expect(ohne("SKR03", "2700")).toBe(
      "Im SKR03 liegen Aufwandskonten von 4000 bis 4999 und Ertragskonten von 8000 bis 8999. Für Zins- und Privatkonten nennt die Elternkategorie die Nummern.",
    );
    expect(ohne("SKR04", "7400")).toBe(
      "Im SKR04 liegen Aufwandskonten von 6000 bis 6999 und Ertragskonten von 4000 bis 4999. Für Zins- und Privatkonten nennt die Elternkategorie die Nummern.",
    );
  });
});

describe("Elternkonto einer Rechnungsposition", () => {
  it("folgt Behandlung und Satz", () => {
    expect(ertragElternDerRechnung("regulaer", 1900)).toBe("erloese19");
    expect(ertragElternDerRechnung("regulaer", 700)).toBe("erloese7");
    expect(ertragElternDerRechnung("steuerfrei", 0)).toBe("erloeseSteuerfrei");
    expect(ertragElternDerRechnung("kleinunternehmer", 0)).toBe("erloeseKleinunternehmer");
  });

  it("fehlt, wo DATEV die Kennzahl nur am eingebauten Konto führt oder kein Umsatz vorliegt", () => {
    expect(ertragElternDerRechnung("regulaer", 0)).toBeNull();
    for (const behandlung of [
      "nicht_steuerbar",
      "reverse_charge",
      "bauleistung_13b",
      "drittland",
      "eu_sonstige",
      "ig_lieferung",
      "ausfuhr",
      "steuerfrei_vorsteuer",
    ] as const)
      expect(ertragElternDerRechnung(behandlung, 0), behandlung).toBeNull();
  });
});

describe.each(KR)("Rechnung mit eigenem Erlöskonto (%s)", (kr) => {
  const eigen = kr === "SKR03" ? "8410" : "4410";
  const erloes = ACCOUNTS[kr].erloese[1900];
  const totals = totalsFromTaxes([{ rate: 1900, base: 150_00, tax: 28_50 }]);
  const positionen = [
    { taxRate: 1900 as const, net: 100_00 },
    { taxRate: 1900 as const, net: 50_00, konto: eigen },
  ];

  it.each(["ist", "soll"] as const)("%s: bucht die Positionen getrennt, Steuer und Schlüssel bleiben gleich", (art) => {
    const ohne = invoicePosting(totals, kr, art);
    const mit = invoicePosting(totals, kr, art, "regulaer", false, positionen);
    expect(mit.filter((l) => l.taxCode === "USt19" && l.credit !== totals.tax).map(({ account, credit }) => [account, credit])).toEqual([
      [erloes, 100_00],
      [eigen, 50_00],
    ]);
    // Aufgelöst und je Konto zusammengezählt ist es dieselbe Buchung
    const summe = (lines: typeof mit) => {
      const konten = new Map<string, number>();
      for (const l of lines) {
        const konto = `${resolveOwnAccount(kr, l.account, new Map([[eigen, "erloese19"]]))}|${l.taxCode}`;
        konten.set(konto, (konten.get(konto) ?? 0) + l.credit - l.debit);
      }
      return konten;
    };
    expect(summe(mit)).toEqual(summe(ohne));
  });

  it("ohne eigenes Konto bucht eine Rechnung Zeile für Zeile wie bisher", () => {
    const ohneKonto = positionen.map(({ taxRate, net }) => ({ taxRate, net }));
    expect(invoicePosting(totals, kr, "ist", "regulaer", false, ohneKonto)).toEqual(invoicePosting(totals, kr, "ist"));
  });

  it("trennt dieselbe Kostenstelle nach Konten und nennt das Konto nicht als Feld der Zeile", () => {
    const mit = invoicePosting(
      totals,
      kr,
      "ist",
      "regulaer",
      false,
      positionen.map((p) => ({ ...p, kost1: "100" })),
    );
    expect(mit.filter((l) => l.kost1 === "100" && [erloes, eigen].includes(l.account as never)).map((l) => [l.account, l.credit])).toEqual([
      [erloes, 100_00],
      [eigen, 50_00],
    ]);
    expect(mit.some((l) => "konto" in l)).toBe(false);
  });
});

describe.each(KR)("Direkt buchen auf ein eigenes Erlöskonto (%s)", (kr) => {
  const faelle: [Omit<KategorieAngabe, "ownAccount">, ErtragEltern][] = [
    [{ kategorie: "erloese", steuersatz: 1900 }, "erloese19"],
    [{ kategorie: "erloese", steuersatz: 700 }, "erloese7"],
    [{ kategorie: "erloese", steuersatz: 0 }, "erloeseKleinunternehmer"],
    [{ kategorie: "steuerfrei", steuersatz: 0, exemption: { number: "21", letter: "a" } }, "erloeseSteuerfrei"],
    [{ kategorie: "sonstigeErtraege", steuersatz: 1900 }, "sonstigeErtraege"],
    [{ kategorie: "sonstigeErtraege", steuersatz: 700 }, "sonstigeErtraege"],
  ];

  it.each(faelle)("%o: nur die Kontonummer der Erlöszeile ändert sich, auch bei einer Erstattung", (ohne, eltern) => {
    const account = ertragNummern(kr, eltern)[0]!;
    const mit = { ...ohne, ownAccount: { id: "1", account, name: "Workshops", parentCategory: eltern } };
    expect(direktElternkategorie(ohne.kategorie, ohne.steuersatz)).toBe(eltern);
    for (const betrag of [119_00, -119_00]) {
      const erwartet = kategoriePosting(ohne, betrag, kr).map((l) => (l.account === ERTRAG_ELTERN[eltern][kr] ? { ...l, account } : l));
      expect(erwartet.filter((l) => l.account === account)).toHaveLength(1);
      expect(kategoriePosting(mit, betrag, kr)).toEqual(erwartet);
    }
    expect(kategorieAnzeige(mit, kr)).toBe(`Workshops (${account})`);
    expect(kategorieVorschlag(mit, 119_00, kr, 2026)[0]).toMatchObject({ konto: account, kontoName: "Workshops" });
  });

  it("lehnt ein Konto mit anderem Elternkonto ab, auch bei nicht steuerbaren Einnahmen", () => {
    const eigenes = (parentCategory: ErtragEltern) => ({ id: "1", account: ertragNummern(kr, parentCategory)[0]!, name: "Workshops", parentCategory });
    const passtNicht = "Das eigene Konto passt nicht zu Kategorie und Steuersatz dieser Einnahme.";
    expect(kategorieFehler({ kategorie: "erloese", steuersatz: 700, ownAccount: eigenes("erloese19") }, false)).toBe(passtNicht);
    expect(kategorieFehler({ kategorie: "sonstigeErtraege", steuersatz: 1900, ownAccount: eigenes("erloese19") }, false)).toBe(passtNicht);
    expect(kategorieFehler({ kategorie: "nichtSteuerbar", steuersatz: 0, ownAccount: eigenes("sonstigeErtraege") }, false)).toBe(passtNicht);
    expect(kategorieFehler({ kategorie: "telefon", steuersatz: 0, ownAccount: eigenes("erloese19") }, false)).toBe(
      "Das eigene Konto passt nicht zur Kategorie dieser Ausgabe.",
    );
  });
});
