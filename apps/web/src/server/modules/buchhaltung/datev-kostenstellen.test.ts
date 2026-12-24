import { splitEntry } from "@haben/import";
import { describe, expect, it } from "vitest";
import { datevKostenstellenProblem, datevZeilen } from "./datev-kostenstellen.ts";

/*
 * KOST an Steuerzeilen (#484): Die Journalzeile der Umsatzsteuer trägt die KOST1 ihres Erlöses, DATEV führt sie dort nicht.
 */

const zeile = (account: string, debit: number, credit: number, kost1: string | null = null, kost2: string | null = null) => ({
  account,
  debit,
  credit,
  taxCode: null,
  kost1,
  kost2,
});

/** Direktbuchung eines Zahlungsdienstleisters mit Erlös (KOST1 A), Umsatzsteuer (KOST1 A) und Gebühr (KOST1 B) in einer Buchung */
const mitGebuehr = [zeile("1360", 11_800, 0), zeile("4970", 100, 0, "B"), zeile("8400", 0, 10_000, "A"), zeile("1776", 0, 1_900, "A")];
const buchung = (lines: typeof mitGebuehr) => ({ date: "2026-10-15", description: "Stripe", lines });

describe("datevZeilen", () => {
  it.each([
    ["SKR03", "4900", "1590"],
    ["SKR04", "6300", "1370"],
  ] as const)("exportiert die Umlage je KOST1 über ein ausgeglichenes Verrechnungskonto (%s)", (rahmen, konto, zwischen) => {
    const lines = [zeile(konto, 0, 20000, "POOL", "P"), zeile(konto, 14000, 0, "1", "P"), zeile(konto, 6000, 0, "3", "P")];
    const saetze = splitEntry({ ...buchung(lines), voucher: "", locked: true }, rahmen);
    expect(saetze.map((z) => [z.account, z.contraAccount, z.amount, z.kost1, z.kost2])).toEqual([
      [zwischen, konto, 20000, "POOL", "P"],
      [konto, zwischen, 14000, "1", "P"],
      [konto, zwischen, 6000, "3", "P"],
    ]);
  });
  it("lässt KOST1 und KOST2 an Steuerkonten weg, alles andere bleibt", () => {
    expect(datevZeilen("SKR03", mitGebuehr)).toEqual([
      zeile("1360", 11_800, 0),
      zeile("4970", 100, 0, "B"),
      zeile("8400", 0, 10_000, "A"),
      zeile("1776", 0, 1_900),
    ]);
    expect(datevZeilen("SKR03", [zeile("1576", 190, 0, "A", "X")])).toEqual([zeile("1576", 190, 0)]);
  });

  it("fasst eine Steuerzeile, die nur wegen der KOST1 geteilt ist, wieder zu einer Zeile je Konto und Seite zusammen", () => {
    const geteilt = [
      zeile("4530", 6_000, 0, "A"),
      zeile("4530", 4_000, 0, "B"),
      { ...zeile("1576", 1_140, 0, "A"), euerGruppierung: 0 },
      { ...zeile("1576", 760, 0, "B"), euerGruppierung: 0 },
      zeile("1600", 0, 11_900),
    ];
    expect(datevZeilen("SKR03", geteilt)).toEqual([
      zeile("4530", 6_000, 0, "A"),
      zeile("4530", 4_000, 0, "B"),
      { ...zeile("1576", 1_900, 0), euerGruppierung: 0 },
      zeile("1600", 0, 11_900),
    ]);
    // Daraus entstehen dieselben Buchungssätze wie ohne KOST1 an der Steuer: ein Satz für die Vorsteuer
    const saetze = splitEntry({ ...buchung(geteilt), voucher: "", locked: false, lines: datevZeilen("SKR03", geteilt) }, "SKR03");
    expect(saetze.map(({ account, contraAccount, amount, kost1 }) => [account, contraAccount, amount, kost1])).toEqual([
      ["4530", "1600", 6_000, "A"],
      ["4530", "1600", 4_000, "B"],
      ["1576", "1600", 1_900, null],
    ]);
  });

  it("fasst auch den Teil ohne KOST1 mit ein: Position A mit KOST1, Position B ohne", () => {
    const geteilt = [
      zeile("4530", 6_000, 0, "A"),
      zeile("4530", 4_000, 0),
      { ...zeile("1576", 1_140, 0, "A"), euerGruppierung: 0 },
      { ...zeile("1576", 760, 0), euerGruppierung: 0 },
      zeile("1600", 0, 11_900),
    ];
    expect(datevZeilen("SKR03", geteilt).filter((z) => z.account === "1576")).toEqual([{ ...zeile("1576", 1_900, 0), euerGruppierung: 0 }]);
  });

  it("hält Steuerzeilen verschiedener Sätze auseinander", () => {
    const saetze = [
      { ...zeile("1776", 0, 1_140, "A"), euerGruppierung: 0 },
      { ...zeile("1776", 0, 760, "B"), euerGruppierung: 0 },
      { ...zeile("1776", 0, 70, "A"), euerGruppierung: 1 },
      { ...zeile("1776", 0, 30, "B"), euerGruppierung: 1 },
    ];
    expect(datevZeilen("SKR03", saetze).map((z) => z.credit)).toEqual([1_900, 100]);
  });

  it("Zeilen ohne KOST oder auf anderen Konten bleiben unberührt, auch mehrere auf demselben Konto", () => {
    const ohne = [zeile("1776", 0, 1_000), zeile("1776", 0, 900), zeile("8400", 0, 5_000)];
    expect(datevZeilen("SKR03", ohne)).toEqual(ohne);
  });
});

describe("datevKostenstellenProblem", () => {
  it("Gegenprobe: mit KOST1 an der Umsatzsteuer paart splitEntry Gebühr B gegen Umsatzsteuer A und bricht ab", () => {
    expect(() => splitEntry({ ...buchung(mitGebuehr), voucher: "", locked: false }, "SKR03")).toThrow(/Verschiedene KOST1-Kennungen/);
  });

  it("ohne die KOST1 an der Steuerzeile lässt sich die Buchung exportieren", () => {
    expect(datevKostenstellenProblem({ kontenrahmen: "SKR03" }, buchung(mitGebuehr))).toBeNull();
  });

  it("ein echter Konflikt auf anderen Konten bleibt ein Problem", () => {
    const konflikt = [zeile("4530", 5_000, 0, "A"), zeile("4930", 0, 5_000, "B")];
    expect(datevKostenstellenProblem({ kontenrahmen: "SKR03" }, buchung(konflikt as typeof mitGebuehr))).toMatch(/Verschiedene KOST1-Kennungen/);
  });
});
