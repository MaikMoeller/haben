import { ACCOUNTS, DATEV_13B_OHNE_SATZ, documentPosting, invoicePosting, type Kontenrahmen, type SelfAssessedTax } from "@haben/core";
import { describe, expect, it } from "vitest";
import { buildDatevBuchungsstapel, type DatevExportEntry, splitEntry } from "./datev-export.ts";
import { datevSteuerstapel } from "./datev-export-steuer.ts";
import { datevZeilen } from "./datev-steuer.ts";
import { parseDatevBuchungsstapel } from "./datev.ts";

const totals = (rate: 700 | 1900, net: number, selbst = false) => {
  const tax = (net * rate) / 10_000;
  return { net, tax, gross: selbst ? net : net + tax, taxes: [{ rate, base: net, tax }] };
};

const eintrag = (lines: DatevExportEntry["lines"]): DatevExportEntry => ({
  date: "2026-03-15",
  description: "Test",
  voucher: "B-123",
  locked: true,
  lines,
});

function beleg(kr: Kontenrahmen, rate: 700 | 1900, art: SelfAssessedTax | null, abzug: boolean | number = true) {
  const betrag = art === "ig_erwerb" ? 500_00 : art ? 200_00 : 100_00;
  const [buero, software, anlage] = kr === "SKR03" ? ["4930", "4964", "0420"] : ["6815", "6837", "0650"];
  return eintrag(
    documentPosting(totals(rate, betrag, !!art), "software", kr, "gmbh", "bank", abzug, art === "ig_erwerb" ? anlage : art ? software : buero, 0, art),
  );
}

function exportieren(kr: Kontenrahmen, entry: DatevExportEntry) {
  const header = {
    beraterNr: "29098",
    mandantNr: "55003",
    fiscalYearStart: "2026-01-01",
    dateFrom: "2026-01-01",
    dateTo: "2026-12-31",
    description: "Test",
    kontenrahmen: kr,
    createdAt: new Date(),
  };
  const { entries, getrennt } = datevSteuerstapel([entry], kr);
  const vorher = buildDatevBuchungsstapel(header, [entry]);
  const nachher = buildDatevBuchungsstapel(header, entries);
  // Beide CSVs einlesen. Eine gleich hohe Steuer auf einem anderen Konto genügt nicht.
  const salden = (bytes: Uint8Array) => {
    const s = new Map<string, number>();
    for (const b of parseDatevBuchungsstapel(bytes).bookings) {
      const { zeilen, hinweis } = datevZeilen(b, kr);
      expect(hinweis).toBeNull();
      for (const z of zeilen) s.set(z.account, (s.get(z.account) ?? 0) + z.saldo);
    }
    return s;
  };
  expect(salden(nachher.bytes)).toEqual(salden(vorher.bytes));
  if (getrennt.length) expect(nachher.bytes).toEqual(vorher.bytes);
  return { getrennt, rows: nachher.rows };
}

describe.each(["SKR03", "SKR04"] as const)("DATEV mit Steuerschlüssel %s (#4274)", (kr) => {
  const a = ACCOUNTS[kr];
  it.each([1900, 700] as const)("Soll-Rechnung zu %i brutto mit Automatik, Ist mit nicht fälliger Steuer bleibt getrennt", (rate) => {
    const t = totals(rate, 1000_00);
    const soll = eintrag(invoicePosting(t, kr, "soll"));
    expect(exportieren(kr, soll)).toMatchObject({
      getrennt: [],
      rows: [{ account: a.forderungen, contraAccount: a.erloese[rate], amount: t.gross, buKey: "" }],
    });
    const ist = eintrag(invoicePosting(t, kr, "ist"));
    expect(exportieren(kr, ist).getrennt).toEqual([ist]);
  });

  it("führt zwei Steuersätze getrennt je Satz zusammen, auch in der Gegenbuchung", () => {
    const taxes = [...totals(1900, 100_00).taxes, ...totals(700, 50_00).taxes];
    const lines = invoicePosting({ net: 150_00, tax: 22_50, gross: 172_50, taxes }, kr, "soll");
    for (const e of [eintrag(lines), { ...eintrag(lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }))), reversesId: "original" }]) {
      const { getrennt, rows } = exportieren(kr, e);
      expect(getrennt).toEqual([]);
      expect(rows.map((r) => [r.contraAccount, r.amount, r.buKey, r.generalReversal])).toEqual([
        [a.erloese[1900], 119_00, "", !!e.reversesId],
        [a.erloese[700], 53_50, "", !!e.reversesId],
      ]);
    }
  });

  it.each([
    [null, 1900, "9", 119_00],
    [null, 700, "8", 107_00],
    ["eu", 1900, "506", 200_00],
    ["drittland", 1900, "511", 200_00],
    ["bau", 1900, "526", 200_00],
    ["ig_erwerb", 1900, "701", 500_00],
    ["ig_erwerb", 700, "702", 500_00],
  ] as const)("Beleg %s %i mit BU %s, auch bei Storno und Korrektur", (art, rate, buKey, amount) => {
    const original = beleg(kr, rate, art);
    original.lines[0]!.kost1 = "Team";
    const umgekehrt = original.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
    for (const e of [original, eintrag(umgekehrt), { ...eintrag(umgekehrt), reversesId: "original" }]) {
      expect(exportieren(kr, e)).toMatchObject({
        getrennt: [],
        rows: [
          {
            account: a.verbindlichkeiten,
            contraAccount: original.lines[0]!.account,
            amount,
            buKey,
            kost1: "Team",
            side: e === original ? "H" : "S",
            generalReversal: !!e.reversesId,
          },
        ],
      });
    }
  });

  it.each([
    ["eu", "507"],
    ["drittland", "512"],
    ["bau", "527"],
  ] as const)("§ 13b %s mit 7 %% nur auf den passenden DATEV-Konten", (art, buKey) => {
    const e = beleg(kr, 700, art);
    expect(exportieren(kr, e).getrennt).toEqual([e]);
    const konten = DATEV_13B_OHNE_SATZ[kr];
    const passend = eintrag(
      e.lines.map((l) => ({ ...l, account: l.account === a.ustRc ? konten.ust : l.account === a.vorsteuerRc ? konten.vorsteuer : l.account })),
    );
    expect(exportieren(kr, passend)).toMatchObject({ getrennt: [], rows: [{ amount: 200_00, buKey }] });
  });

  it("nennt die Einfuhrumsatzsteuer und exportiert sie weiter ohne Schlüssel", () => {
    const zoll = { net: 190_00, tax: 0, gross: 190_00, taxes: [{ rate: 0, base: 190_00, tax: 0 }] };
    const e = eintrag(documentPosting(zoll, "einfuhrumsatzsteuer", kr, "gmbh", "bank"));
    expect(exportieren(kr, e)).toMatchObject({ getrennt: [e], rows: [{ amount: 190_00, buKey: "" }] });
  });

  it("führt bei abweichenden Sätzen am Belegdatum keine zeitabhängigen Schlüssel ein", () => {
    const eingang = { ...beleg(kr, 1900, null), date: "2020-07-01" };
    expect(exportieren(kr, eingang).getrennt).toEqual([eingang]);
    expect(exportieren(kr, { ...eingang, date: "2020-06-30" }).rows).toMatchObject([{ buKey: "9" }]);
  });

  it("verhindert im zweiten Halbjahr 2020 auch die zeitabhängige Bruttozeile für sonstige Erträge", () => {
    const ertrag = eintrag([
      { account: a.bank, debit: 119_00, credit: 0 },
      { account: a.sonstigeErtraege, debit: 0, credit: 100_00, taxCode: "USt19" },
      { account: a.ust[1900], debit: 0, credit: 19_00, taxCode: "USt19" },
    ]);
    const e = { ...ertrag, sonstigerErtrag: true, date: "2020-07-01" };
    const { entries, getrennt } = datevSteuerstapel([e], kr);
    expect(getrennt).toEqual([e]);
    expect(splitEntry(entries[0]!, kr)).toMatchObject([
      { contraAccount: a.sonstigeErtraege, amount: 100_00, buKey: "" },
      { contraAccount: a.ust[1900], amount: 19_00, buKey: "" },
    ]);
    expect(splitEntry(e, kr)).toMatchObject([{ amount: 119_00, buKey: "3" }]);
    expect(exportieren(kr, { ...e, date: "2021-01-01" })).toMatchObject({ getrennt: [], rows: [{ amount: 119_00, buKey: "3" }] });
  });

  it("meldet auch steuerpflichtige Grundlagen, deren Steuer auf null Cent rundet", () => {
    const klein = { net: 2, tax: 0, gross: 2, taxes: [{ rate: 1900, base: 2, tax: 0 }] };
    const rechnung = eintrag(invoicePosting(klein, kr, "soll"));
    const eu = eintrag(documentPosting(klein, "software", kr, "gmbh", "bank", true, undefined, 0, "eu"));
    expect(exportieren(kr, rechnung)).toMatchObject({ getrennt: [rechnung], rows: [{ amount: 2, buKey: "40" }] });
    expect(exportieren(kr, eu)).toMatchObject({ getrennt: [eu], rows: [{ amount: 2, buKey: "" }] });
  });

  it("nennt Rundungsdifferenz, anteiligen Abzug und fehlende Zuordnung, aber keine steuerfreie Zahlung", () => {
    const rundung = beleg(kr, 1900, null);
    rundung.lines[0]!.debit++;
    rundung.lines[1]!.debit--;
    const ohne = beleg(kr, 1900, "eu");
    ohne.lines[0]!.taxCode = null;
    const faelle = [rundung, ohne, beleg(kr, 1900, "eu", 5000), beleg(kr, 1900, null, 5000)];
    const zahlung = eintrag([
      { account: a.bank, debit: 100, credit: 0 },
      { account: a.forderungen, debit: 0, credit: 100 },
    ]);
    expect(datevSteuerstapel([...faelle, zahlung], kr).getrennt).toEqual(faelle);
    for (const e of faelle) expect(exportieren(kr, e).getrennt).toEqual([e]);
  });
});
