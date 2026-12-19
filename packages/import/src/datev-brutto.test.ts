import { ACCOUNTS } from "@haben/core";
import { describe, expect, it } from "vitest";
import { buildDatevBuchungsstapel, type DatevExportEntry, splitEntry } from "./datev-export.ts";
import { datevZeilen } from "./datev-steuer.ts";
import { parseDatevBuchungsstapel } from "./datev.ts";

/* Sonstige betriebliche Erträge gehen brutto mit Steuerschlüssel 3 bzw. 2 in den Stapel (#2347). Alle Beträge sind erfunden. */

type Rahmen = "SKR03" | "SKR04";

function eintrag(kr: Rahmen, rate: 1900 | 700, netto: number, steuer: number, gegenbuchung = false): DatevExportEntry {
  const a = ACCOUNTS[kr];
  const zeile = (account: string, soll: number, haben: number) =>
    gegenbuchung ? { account, debit: haben, credit: soll } : { account, debit: soll, credit: haben };
  return {
    date: "2026-10-15",
    description: "Erika Beispiel",
    voucher: "",
    locked: false,
    reversesId: gegenbuchung ? "urspruenglich" : null,
    sonstigerErtrag: true,
    lines: [zeile(a.bank, netto + steuer, 0), zeile(a.sonstigeErtraege, 0, netto), zeile(a.ust[rate], 0, steuer)],
  };
}

const kurz = (e: DatevExportEntry, kr: Rahmen) => splitEntry(e, kr).map((r) => `${r.side} ${r.account}/${r.contraAccount}/${r.buKey}/${r.amount}`);

/** Stapel wieder einlesen und je Konto Soll − Haben bilden, mit der Steuer, die der Import aus dem Schlüssel abteilt */
function ruecklesen(e: DatevExportEntry, kr: Rahmen) {
  const header = { beraterNr: "29098", mandantNr: "55003", fiscalYearStart: "2026-01-01", dateFrom: "2026-01-01", dateTo: "2026-12-31" };
  const { bytes } = buildDatevBuchungsstapel({ ...header, description: "Test", kontenrahmen: kr, createdAt: new Date("2026-12-01T12:00:00Z") }, [e]);
  const salden: Record<string, number> = {};
  for (const buchung of parseDatevBuchungsstapel(bytes).bookings) {
    const { zeilen, hinweis } = datevZeilen(buchung, kr);
    expect(hinweis).toBeNull();
    for (const z of zeilen) salden[z.account] = (salden[z.account] ?? 0) + z.saldo;
  }
  return salden;
}

const journal = (e: DatevExportEntry) => Object.fromEntries(e.lines.map((l) => [l.account, l.debit - l.credit]));

describe("DATEV-Export der sonstigen betrieblichen Erträge", () => {
  it.each([
    ["SKR03", 1900, "3", 100_00, 19_00],
    ["SKR03", 700, "2", 100_00, 7_00],
    ["SKR04", 1900, "3", 100_00, 19_00],
    ["SKR04", 700, "2", 100_00, 7_00],
  ] as const)("%s, %i: eine Bruttozeile mit BU %s, auch in der Gegenbuchung; der Import teilt sie wieder", (kr, rate, bu, netto, steuer) => {
    const a = ACCOUNTS[kr];
    const buchung = eintrag(kr, rate, netto, steuer);
    const storno = eintrag(kr, rate, netto, steuer, true);
    expect(kurz(buchung, kr)).toEqual([`S ${a.bank}/${a.sonstigeErtraege}/${bu}/${netto + steuer}`]);
    expect(kurz(storno, kr)).toEqual([`H ${a.bank}/${a.sonstigeErtraege}/${bu}/${netto + steuer}`]);
    expect(splitEntry(storno, kr)[0]!.generalReversal).toBe(true);
    expect(ruecklesen(buchung, kr)).toEqual(journal(buchung));
    expect(ruecklesen(storno, kr)).toEqual(journal(storno));
  });

  it("bleibt bei getrennten Zeilen, wenn die Steuer nicht zum Bruttobetrag passt", () => {
    expect(kurz(eintrag("SKR04", 1900, 101_00, 18_00), "SKR04")).toEqual(["S 1800/4830//10100", "S 1800/3806//1800"]);
  });

  it("lässt Buchungen auf dem Konto, die nicht aus dieser Kategorie stammen, wie bisher", () => {
    const frei = { ...eintrag("SKR04", 1900, 100_00, 19_00), sonstigerErtrag: false };
    expect(kurz(frei, "SKR04")).toEqual(["S 1800/4830//10000", "S 1800/3806//1900"]);
  });
});
