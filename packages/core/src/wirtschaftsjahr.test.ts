import { describe, expect, it } from "vitest";
import { monthIndex } from "./afa-stufenplan.ts";
import { bwaZeitraum } from "./bwa-zeitraum.ts";
import {
  WIRTSCHAFTSJAHR_KALENDERJAHR,
  kalenderjahr,
  kalenderjahrZeitraum,
  stichtagVerschoben,
  pruefeWirtschaftsjahrEinstellung,
  wirtschaftsjahr,
  wirtschaftsjahrBis,
  wirtschaftsjahrZu,
  type WirtschaftsjahrEinstellung,
  wirtschaftsjahrNummer,
} from "./wirtschaftsjahr.ts";

// Wie die Firmendaten: Beginnmonat (company.wirtschaftsjahr_beginn), Gründungstag (company.founded_on)
const OKTOBER: WirtschaftsjahrEinstellung = { beginnMonat: 10 };
const ab = (gruendung: string, e = OKTOBER): WirtschaftsjahrEinstellung => ({ ...e, gruendung });

describe("Kalenderjahr als Wirtschaftsjahr: wie bisher in Haben", () => {
  it.each(["2024-01-01", "2024-02-29", "2026-06-15", "2026-12-31", "2027-01-01"])("%s gehört zum Kalenderjahr", (datum) => {
    const jahr = kalenderjahr(datum);
    expect(wirtschaftsjahrZu(datum, WIRTSCHAFTSJAHR_KALENDERJAHR)).toEqual({
      ...bwaZeitraum("jahr", jahr, undefined, WIRTSCHAFTSJAHR_KALENDERJAHR),
      jahr,
      bezeichnung: String(jahr),
      rumpf: false,
    });
    expect(wirtschaftsjahr(jahr, WIRTSCHAFTSJAHR_KALENDERJAHR)).toEqual(wirtschaftsjahrZu(datum, WIRTSCHAFTSJAHR_KALENDERJAHR));
  });

  it("Kalenderjahr als Zeitraum: 01.01. bis 31.12., wie die BWA", () => {
    expect(kalenderjahrZeitraum(2026)).toEqual({ von: "2026-01-01", bis: "2026-12-31" });
    expect(kalenderjahrZeitraum(2026)).toEqual(bwaZeitraum("jahr", 2026, undefined, WIRTSCHAFTSJAHR_KALENDERJAHR));
  });

  it("Monatsindex wie die AfA: Ende des Wirtschaftsjahres ist year * 12 + 11", () => {
    expect(monthIndex(wirtschaftsjahr(2026, WIRTSCHAFTSJAHR_KALENDERJAHR)!.bis)).toBe(2026 * 12 + 11);
  });
});

describe("Jahre unter 1000: vierstellig wie ein ISO-Datum", () => {
  it("0002-01-02, ein Zwischenstand beim Tippen ins Datumsfeld, ist das Wirtschaftsjahr 2", () => {
    expect(wirtschaftsjahrZu("0002-01-02", { beginnMonat: 1 })).toMatchObject({ von: "0002-01-01", bis: "0002-12-31", jahr: 2 });
    expect(wirtschaftsjahrZu("0099-10-01", { beginnMonat: 10 })).toMatchObject({ von: "0099-10-01", bis: "0100-09-30", jahr: 100 });
    expect(kalenderjahrZeitraum(2)).toEqual({ von: "0002-01-01", bis: "0002-12-31" });
  });
});

describe("Beginn Oktober", () => {
  it("01.10.2026 bis 30.09.2027 ist „2027“, gezeigt als 2026/27", () => {
    const wj = { von: "2026-10-01", bis: "2027-09-30", jahr: 2027, bezeichnung: "2026/27", rumpf: false };
    expect(wirtschaftsjahrZu("2026-10-01", OKTOBER)).toEqual(wj);
    expect(wirtschaftsjahrZu("2027-09-30", OKTOBER)).toEqual(wj);
    expect(wirtschaftsjahr(2027, OKTOBER)).toEqual(wj);
    expect(wirtschaftsjahrBis("2027-09-30", OKTOBER)).toEqual(wj);
    expect(wirtschaftsjahrBis("2027-12-31", OKTOBER)).toBeNull();
  });

  it("30.09.2026 gehört zum Wirtschaftsjahr davor", () => {
    expect(wirtschaftsjahrZu("2026-09-30", OKTOBER)).toMatchObject({ von: "2025-10-01", bis: "2026-09-30", jahr: 2026 });
  });

  it("Beginn Dezember: 01.12.2026 bis 30.11.2027", () => {
    const dezember = { beginnMonat: 12 };
    expect(wirtschaftsjahrZu("2026-12-01", dezember)).toMatchObject({ von: "2026-12-01", bis: "2027-11-30", jahr: 2027 });
    expect(wirtschaftsjahrZu("2026-11-30", dezember)).toMatchObject({ von: "2025-12-01", bis: "2026-11-30", jahr: 2026 });
  });

  it("Beginn März endet im Schaltjahr am 29.02.", () => {
    const maerz = { beginnMonat: 3 };
    expect(wirtschaftsjahrZu("2027-03-01", maerz)).toMatchObject({ von: "2027-03-01", bis: "2028-02-29", jahr: 2028 });
    expect(wirtschaftsjahrZu("2028-03-01", maerz)).toMatchObject({ bis: "2029-02-28" });
  });
});

describe("Rumpfwirtschaftsjahr bei Gründung (§ 8b Satz 2 Nr. 1 EStDV)", () => {
  it("Gründung 15.03.2026: 15.03.2026 bis 30.09.2026 ist „2026“", () => {
    const e = ab("2026-03-15");
    const erstes = { von: "2026-03-15", bis: "2026-09-30", jahr: 2026, bezeichnung: "2026", rumpf: true };
    expect(wirtschaftsjahrZu("2026-04-20", e)).toEqual(erstes);
    expect(wirtschaftsjahr(2026, e)).toEqual(erstes);
    expect(wirtschaftsjahr(2027, e)).toEqual({ von: "2026-10-01", bis: "2027-09-30", jahr: 2027, bezeichnung: "2026/27", rumpf: false });
  });

  it("Gründung 15.11.2026: 2026 endet keines, das erste ist 15.11.2026 bis 30.09.2027 („2027“)", () => {
    const e = ab("2026-11-15");
    expect(wirtschaftsjahr(2026, e)).toBeNull();
    expect(wirtschaftsjahr(2027, e)).toEqual({ von: "2026-11-15", bis: "2027-09-30", jahr: 2027, bezeichnung: "2026/27", rumpf: true });
  });

  it("Gründung am letzten Tag des Wirtschaftsjahres: ein Rumpfwirtschaftsjahr von einem Tag", () => {
    const e = ab("2026-09-30");
    const erstes = { von: "2026-09-30", bis: "2026-09-30", jahr: 2026, bezeichnung: "2026", rumpf: true };
    expect(wirtschaftsjahr(2026, e)).toEqual(erstes);
    expect(wirtschaftsjahrBis("2026-09-30", e)).toEqual(erstes);
    expect(wirtschaftsjahr(2025, e)).toBeNull();
  });

  it("ohne Gründungstag (founded_on leer) wie ohne Angabe", () => {
    expect(wirtschaftsjahrZu("2026-04-20", { beginnMonat: 10, gruendung: null })).toEqual(wirtschaftsjahrZu("2026-04-20", OKTOBER));
  });

  it("Gründung am regulären Beginn ist kein Rumpfwirtschaftsjahr", () => {
    expect(wirtschaftsjahrZu("2026-12-01", ab("2026-10-01"))).toMatchObject({ von: "2026-10-01", rumpf: false });
  });

  it("lehnt ein Datum ab, das keines ist", () => {
    for (const datum of ["2026-02-30", "2026-13-01", "20260401", ""]) {
      expect(() => wirtschaftsjahrZu(datum, OKTOBER)).toThrow("ist kein Datum");
    }
  });

  it("wirtschaftsjahrBis lehnt auch mit Gründungstag ein Datum ab, das keines ist", () => {
    for (const datum of ["2026-02-30", "2026-13-01", ""]) {
      expect(() => wirtschaftsjahrBis(datum, ab("2026-03-15"))).toThrow("ist kein Datum");
    }
    expect(() => wirtschaftsjahrBis("2026-01-31", ab("2026-03-15", { beginnMonat: 13 }))).toThrow("Beginnmonat 13");
  });

  it("ein Datum vor der Gründung gehört zu keinem Wirtschaftsjahr", () => {
    expect(() => wirtschaftsjahrZu("2026-03-14", ab("2026-03-15"))).toThrow("vor der Gründung");
    expect(wirtschaftsjahrBis("2025-09-30", ab("2026-03-15"))).toBeNull();
  });

  it("Rumpfwirtschaftsjahr ab Gründung im März: vom April bis zum 30.09. sind es 6 Monate", () => {
    const wj = wirtschaftsjahr(2026, ab("2026-03-15"))!;
    expect(monthIndex(wj.bis) - monthIndex("2026-04-20") + 1).toBe(6);
  });
});

describe("Prüfung der Einstellung", () => {
  it.each([
    { was: "Beginnmonat 13", e: { beginnMonat: 13 }, meldung: "zwischen 1 und 12" },
    { was: "Beginnmonat 0", e: { beginnMonat: 0 }, meldung: "zwischen 1 und 12" },
    { was: "Beginnmonat 1,5", e: { beginnMonat: 1.5 }, meldung: "zwischen 1 und 12" },
    { was: "Gründungstag kein ISO-Datum", e: ab("2026-3-15"), meldung: "kein Datum" },
  ])("lehnt ab: $was", ({ e, meldung }) => {
    expect(() => pruefeWirtschaftsjahrEinstellung(e)).toThrow(meldung);
    expect(() => wirtschaftsjahrZu("2026-04-20", e)).toThrow(meldung);
    expect(() => wirtschaftsjahr(2026, e)).toThrow(meldung);
  });
});

describe("Abschlussstichtag ein Jahr früher oder später: Monatsende desselben Monats", () => {
  it.each([
    ["2025-12-31", 1, "2026-12-31"],
    ["2025-09-30", 1, "2026-09-30"],
    ["2026-09-30", -1, "2025-09-30"],
    ["2027-02-28", 1, "2028-02-29"],
    ["2028-02-29", 1, "2029-02-28"],
  ] as const)("%s um %i Jahr: %s", (stichtag, jahre, erwartet) => {
    expect(stichtagVerschoben(stichtag, jahre)).toBe(erwartet);
  });
});

describe("wirtschaftsjahrNummer: nur das Jahr, ohne den letzten Tag (#3804)", () => {
  it.each([1, 7, 10, 12])("wie wirtschaftsjahrZu, Beginnmonat %i", (beginnMonat) => {
    for (let monat = 1; monat <= 12; monat++) {
      for (const tag of ["01", "28"]) {
        const datum = `2026-${String(monat).padStart(2, "0")}-${tag}`;
        expect(wirtschaftsjahrNummer(datum, beginnMonat), datum).toBe(wirtschaftsjahrZu(datum, { beginnMonat }).jahr);
      }
    }
  });

  it("nennt auch das Jahr, dessen letzter Tag kein Datum mehr ist", () => {
    expect(wirtschaftsjahrNummer("9999-05-01", 1)).toBe(9999);
    expect(wirtschaftsjahrNummer("9999-06-30", 7)).toBe(9999);
    expect(wirtschaftsjahrNummer("9999-07-01", 7)).toBe(10_000);
  });

  it("lehnt ab, was kein Datum oder kein Monat ist", () => {
    expect(() => wirtschaftsjahrNummer("2026-02-30", 1)).toThrow("kein Datum");
    expect(() => wirtschaftsjahrNummer("2026-02-28", 13)).toThrow("zwischen 1 und 12");
  });
});
