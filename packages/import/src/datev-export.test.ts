import { computeInvoiceTotals, gleichgestellteKonten, invoicePosting, type TaxTreatment } from "@haben/core";
import { describe, expect, it } from "vitest";
import {
  buildDatevBuchungsstapel,
  DATEV_AUTOMATIC_ACCOUNTS,
  DATEV_COLUMNS,
  encodeCp1252,
  splitEntry,
  type DatevExportEntry,
  type DatevExportHeader,
} from "./datev-export.ts";
import { parseDatevBuchungsstapel } from "./datev.ts";

const header: DatevExportHeader = {
  beraterNr: "1001",
  mandantNr: "12345",
  fiscalYearStart: "2026-01-01",
  dateFrom: "2026-01-01",
  dateTo: "2026-12-31",
  description: "Haben 2026",
  kontenrahmen: "SKR03",
  createdAt: new Date(2026, 9, 4, 12, 0, 0, 0),
};

// Rechnung (Ist-Versteuerung), Zahlungseingang mit Umbuchung der Steuer, Beleg mit Privatanteil
const entries: DatevExportEntry[] = [
  {
    date: "2026-09-01",
    description: "Rechnung 2026-001 · Nordwerk Software GmbH",
    voucher: "2026-001",
    locked: true,
    lines: [
      { account: "1400", debit: 119_000, credit: 0 },
      { account: "8400", debit: 0, credit: 100_000 },
      { account: "1766", debit: 0, credit: 19_000 },
    ],
  },
  {
    date: "2026-09-20",
    description: "Zahlung Rechnung 2026-001",
    voucher: "2026-001",
    locked: true,
    lines: [
      { account: "1200", debit: 119_000, credit: 0 },
      { account: "1400", debit: 0, credit: 119_000 },
      { account: "1766", debit: 19_000, credit: 0 },
      { account: "1776", debit: 0, credit: 19_000 },
    ],
  },
  {
    date: "2026-09-25",
    description: "Mobilfunk Funknetz, 20 % privat, Gerät",
    voucher: "MF-0815 / 9",
    locked: true,
    lines: [
      { account: "4920", debit: 3_200, credit: 0 },
      { account: "1576", debit: 608, credit: 0 },
      { account: "1800", debit: 952, credit: 0 },
      { account: "1600", debit: 0, credit: 4_760 },
    ],
  },
];

describe("DATEV-Buchungsstapel", () => {
  it("zerlegt Buchungen in Konto an Gegenkonto und setzt BU 40 auf Automatikkonten", () => {
    expect(splitEntry(entries[0]!, "SKR03").map((r) => [r.amount, r.account, r.contraAccount, r.buKey])).toEqual([
      [100_000, "1400", "8400", "40"],
      [19_000, "1400", "1766", ""],
    ]);
    expect(splitEntry(entries[2]!, "SKR03").map((r) => [r.amount, r.account, r.contraAccount])).toEqual([
      [3_200, "4920", "1600"],
      [952, "1800", "1600"],
      [608, "1576", "1600"],
    ]);
    expect(() => splitEntry({ ...entries[0]!, lines: [{ account: "1400", debit: 1, credit: 0 }] }, "SKR03")).toThrow(/nicht ausgeglichen/);
  });

  it("liest sich mit dem DATEV-Parser wieder ein, Salden je Konto wie im Journal", () => {
    const { bytes } = buildDatevBuchungsstapel(header, entries);
    const stack = parseDatevBuchungsstapel(bytes);
    expect(stack.warnings).toEqual([]);
    expect(stack.header).toMatchObject({ beraterNr: "1001", mandantNr: "12345", fiscalYearStart: "2026-01-01", kontenrahmen: "SKR03", accountLength: 4 });
    const saldo = new Map<string, number>();
    const add = (account: string, value: number) => saldo.set(account, (saldo.get(account) ?? 0) + value);
    for (const b of stack.bookings) {
      add(b.account, b.side === "S" ? b.amount : -b.amount);
      add(b.contraAccount, b.side === "S" ? -b.amount : b.amount);
    }
    const expected = new Map<string, number>();
    for (const e of entries) for (const l of e.lines) expected.set(l.account, (expected.get(l.account) ?? 0) + l.debit - l.credit);
    for (const [account, value] of expected) expect(saldo.get(account) ?? 0, account).toBe(value);
    const first = stack.bookings[0]!;
    expect(first).toMatchObject({ date: "2026-09-01", voucherField1: "2026-001", buKey: "40", text: "Rechnung 2026-001 · Nordwerk Software GmbH" });
    // Belegfeld 1 nur mit erlaubten Zeichen; Umlaute in Windows-1252
    expect(stack.bookings.at(-1)).toMatchObject({ voucherField1: "MF-0815/9", text: "Mobilfunk Funknetz, 20 % privat, Gerät" });
  });

  it("behält bei der 60/40-Kontierung KOST1 und KOST2 in eigenen DATEV-Zeilen", () => {
    const beleg: DatevExportEntry = {
      ...entries[2]!,
      lines: [
        { account: "4530", debit: 6_000, credit: 0, kost1: "0001", kost2: "KFZ A" },
        { account: "4530", debit: 4_000, credit: 0, kost1: "0002", kost2: "B".repeat(36) },
        { account: "1576", debit: 1_900, credit: 0 },
        { account: "70001", debit: 0, credit: 11_900 },
      ],
    };
    const storno = { ...beleg, reversesId: "ursprung", lines: beleg.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })) };
    const { bytes } = buildDatevBuchungsstapel(header, [beleg, storno]);
    const stack = parseDatevBuchungsstapel(bytes);
    expect(stack.bookings.map((b) => b.raw["Generalumkehr (GU)"] ?? "")).toEqual(["", "", "", "1", "1", "1"]);
    expect(stack.bookings.map((b) => [b.amount, b.account, b.contraAccount, b.costCenter1, b.costCenter2])).toEqual([
      [6_000, "4530", "70001", "0001", "KFZ A"],
      [4_000, "4530", "70001", "0002", "B".repeat(36)],
      [1_900, "1576", "70001", "", ""],
      [6_000, "70001", "4530", "0001", "KFZ A"],
      [4_000, "70001", "4530", "0002", "B".repeat(36)],
      [1_900, "70001", "1576", "", ""],
    ]);
  });

  it("lehnt nicht darstellbare Kostenstellenwerte ab", () => {
    const lines = [
      { account: "4530", debit: 6_000, credit: 0, kost1: "A" },
      { account: "70001", debit: 0, credit: 6_000, kost1: "B" },
    ];
    const beleg = { ...entries[2]!, lines };
    expect(() => buildDatevBuchungsstapel(header, [beleg])).toThrow(/KOST1/);
    for (const kost2 of ["A".repeat(37), "KFZ;A"]) {
      expect(() =>
        buildDatevBuchungsstapel(header, [
          {
            ...beleg,
            lines: [
              { ...lines[0]!, kost2 },
              { ...lines[1]!, kost1: "A" },
            ],
          },
        ]),
      ).toThrow(/KOST2/);
    }
  });

  it("behält den BU-Schlüssel bei einem Erlös mit Kostenstelle und lässt die Zahlung ohne Kostenstellen", () => {
    const [rechnung, zahlung] = entries;
    const mitKostenstelle = { ...rechnung!, lines: rechnung!.lines.map((l) => (l.account === "8400" ? { ...l, kost1: "KFZ_A" } : l)) };
    const { bytes } = buildDatevBuchungsstapel(header, [mitKostenstelle, zahlung!]);
    expect(parseDatevBuchungsstapel(bytes).bookings.map((b) => [b.contraAccount, b.buKey, b.costCenter1])).toEqual([
      ["8400", "40", "KFZ_A"],
      ["1766", "", ""],
      ["1400", "", ""],
      ["1776", "", ""],
    ]);
  });

  it("paart gleich hohe Beträge mit Kostenstellen unabhängig von der Lesereihenfolge (#313)", () => {
    const [rechnung] = entries;
    const lines = [
      { account: "1400", debit: 100, credit: 0, kost1: "A" },
      { account: "1401", debit: 100, credit: 0, kost1: "B" },
      { account: "4530", debit: 0, credit: 100, kost1: "B" },
      { account: "4530", debit: 0, credit: 100, kost1: "A" },
    ];
    const vorwaerts = splitEntry({ ...rechnung!, lines }, "SKR03");
    const rueckwaerts = splitEntry({ ...rechnung!, lines: [...lines].reverse() }, "SKR03");
    expect(vorwaerts).toEqual(rueckwaerts);
    expect(vorwaerts.map(({ kost1 }) => kost1)).toEqual(["A", "B"]);
  });

  it("schreibt Formatversion 13 mit 125 Spalten in Kopf, Überschrift und jeder Zeile", () => {
    // Version 13 ergänzt nach „Land“ (Spalte 120) Abrechnungsreferenz bis Abw. Skontokonto
    expect(DATEV_COLUMNS.length).toBe(125);
    expect(DATEV_COLUMNS.indexOf("Land")).toBe(119);
    expect(DATEV_COLUMNS.at(-1)).toBe("Abw. Skontokonto");
    const lines = new TextDecoder("windows-1252").decode(buildDatevBuchungsstapel(header, entries).bytes).split("\r\n").filter(Boolean);
    expect(lines[0]!.split(";").slice(0, 5)).toEqual(['"EXTF"', "700", "21", '"Buchungsstapel"', "13"]);
    for (const line of lines.slice(1)) expect(line.split(";")).toHaveLength(125);
  });

  it("prüft Berater- und Mandantennummer und kodiert Windows-1252", () => {
    expect(() => buildDatevBuchungsstapel({ ...header, beraterNr: "" }, entries)).toThrow(/Beraternummer/);
    expect(() => buildDatevBuchungsstapel({ ...header, mandantNr: "123456" }, entries)).toThrow(/Mandantennummer/);
    expect([...encodeCp1252("Ä€„✓")]).toEqual([0xc4, 0x80, 0x84, 0x3f]);
  });
});

describe("Buchungstext im Stapel (#1356)", () => {
  it("kürzt einen längeren Text auf 60 Zeichen und behält den Anfang, etwa „Aufladung Guthaben“", () => {
    const text60 = "Aufladung Guthaben: Sonstiger Aufwand · Beispiel Mobilfunk Nordlicht mit sehr langem Zusatz";
    expect(text60.length).toBeGreaterThan(60);
    const aufladung: DatevExportEntry = {
      date: "2026-10-07",
      description: text60,
      voucher: "",
      locked: false,
      lines: [
        { account: "1200", debit: 0, credit: 9_000 },
        { account: "4900", debit: 9_000, credit: 0 },
      ],
    };
    const stack = parseDatevBuchungsstapel(buildDatevBuchungsstapel(header, [aufladung]).bytes);
    const [zeile] = stack.bookings;
    expect(zeile!.text).toHaveLength(60);
    expect(zeile!.text).toBe(text60.slice(0, 60));
    // Der Anfang mit dem Merkmal bleibt stehen: Daran erkennt der Abgleich die Zeile wieder
    expect(zeile!.text.startsWith("Aufladung Guthaben")).toBe(true);
  });
});

describe("Kopfzeile: Erzeugt am", () => {
  it("steht in deutscher Zeit, unabhängig von der Zeitzone des Prozesses", () => {
    const createdAt = new Date("2026-10-31T23:30:15.042Z");
    const [kopf] = new TextDecoder("windows-1252").decode(buildDatevBuchungsstapel({ ...header, createdAt }, entries).bytes).split("\r\n");
    expect(kopf!.split(";")[5]).toBe("20261101003015042");
  });
});

describe("Sachentnahme auf den Automatikkonten (#590)", () => {
  // DATEV SKR03 8910/8915, SKR04 4620/4610 „Entnahme durch den Unternehmer für Zwecke außerhalb des Unternehmens (Waren)“
  // sind AM-Konten (DATEV-Kontenrahmen SKR03 Art.-Nr. 11174, SKR04 Art.-Nr. 11175, gültig für 2026). Haben bucht die Umsatzsteuer als eigene Zeile; ohne BU 40 rechnete DATEV sie ein zweites Mal heraus.
  for (const [kr, privat, sach, ust] of [
    ["SKR03", "1800", "8910", "1776"],
    ["SKR03", "1800", "8915", "1771"],
    ["SKR04", "2100", "4620", "3806"],
    ["SKR04", "2100", "4610", "3801"],
    // Bis #598 die Sachentnahme 7 % in SKR04; ebenfalls ein AM-Konto („Verwendung von Gegenständen … 7 % USt“)
    ["SKR04", "2100", "4630", "3801"],
  ] as const) {
    it(`${kr} ${sach}: BU-Schlüssel 40`, () => {
      const rows = splitEntry(
        {
          date: "2026-09-10",
          description: "Sachentnahme",
          voucher: "",
          locked: true,
          lines: [
            { account: privat, debit: 11_900, credit: 0 },
            { account: sach, debit: 0, credit: 10_000 },
            { account: ust, debit: 0, credit: 1_900 },
          ],
        },
        kr,
      );
      expect(rows.find((r) => r.contraAccount === sach || r.account === sach)?.buKey).toBe("40");
    });
  }
});

describe("Private Kfz-Nutzung und Entnahme einer Anlage auf den Automatikkonten (#1970)", () => {
  // DATEV-Kontenrahmen 2026 (SKR03 Art.-Nr. 11174, SKR04 Art.-Nr. 11175): SKR03 8921, SKR04 4645 „Verwendung von Gegenständen
  // für Zwecke außerhalb des Unternehmens 19 % USt (Fahrzeug-Nutzung)“ sind AM-Konten, 8924 bzw. 4639 „ohne USt“ KU-Konten
  // ohne Errechnung der Umsatzsteuer. SKR03 8801/8820, SKR04 6885/4845 „Erlöse aus Verkäufen Sachanlagevermögen 19 % USt
  // (bei Buchverlust bzw. Buchgewinn)“ sind AM-Konten, 8800/8829 bzw. 6889/4849 ohne USt nicht.
  const entry = (privat: string, konto: string, ust: string | null) => ({
    date: "2026-10-15",
    description: "Entnahme",
    voucher: "",
    locked: true,
    lines: [
      { account: privat, debit: ust ? 11_900 : 10_000, credit: 0 },
      { account: konto, debit: 0, credit: 10_000 },
      ...(ust ? [{ account: ust, debit: 0, credit: 1_900 }] : []),
    ],
  });
  for (const [kr, privat, konto, ust] of [
    ["SKR03", "1800", "8921", "1776"],
    ["SKR03", "1800", "8820", "1776"],
    ["SKR03", "1800", "8801", "1776"],
    ["SKR04", "2100", "4645", "3806"],
    ["SKR04", "2100", "4845", "3806"],
    ["SKR04", "2100", "6885", "3806"],
  ] as const) {
    it(`${kr} ${konto} mit Umsatzsteuer: BU-Schlüssel 40`, () => {
      const rows = splitEntry(entry(privat, konto, ust), kr);
      expect(rows.find((r) => r.contraAccount === konto || r.account === konto)?.buKey).toBe("40");
    });
  }
  for (const [kr, privat, konto] of [
    ["SKR03", "1800", "8924"],
    ["SKR03", "1800", "8829"],
    ["SKR04", "2100", "4639"],
    ["SKR04", "2100", "6889"],
  ] as const) {
    it(`${kr} ${konto} ohne Umsatzsteuer: kein BU-Schlüssel`, () => {
      const rows = splitEntry(entry(privat, konto, null), kr);
      expect(rows.find((r) => r.contraAccount === konto || r.account === konto)?.buKey ?? "").toBe("");
    });
  }
});

describe("Verkauf einer Anlage per Rechnung (#2022)", () => {
  // DATEV-Kontenrahmen 2026 (Art.-Nr. 11174/11175): 8827/8828 bzw. 4844/4848 „… steuerfrei § 4 Nr. 1a/1b UStG (bei Buchgewinn)“
  // sind AM-Konten ohne Steuer; wie bei 8120/8125 bzw. 4120/4125 ordnet die Automatik nur die Kennzahl zu und bleibt an.
  // 8820 bzw. 4845 mit 19 % trägt BU 40, weil Haben die Steuer als eigene Zeile bucht.
  const rechnung = (forderung: string, konto: string, ust: string | null) => ({
    date: "2026-10-15",
    description: "Rechnung RE-1 · Kamera",
    voucher: "RE-1",
    locked: true,
    lines: [
      { account: forderung, debit: ust ? 47_600 : 40_000, credit: 0 },
      { account: konto, debit: 0, credit: 40_000 },
      ...(ust ? [{ account: ust, debit: 0, credit: 7_600 }] : []),
    ],
  });
  for (const [kr, forderung, konto, ust] of [
    ["SKR03", "1400", "8820", "1776"],
    ["SKR04", "1200", "4845", "3806"],
  ] as const) {
    it(`${kr} ${konto} mit 19 %: BU-Schlüssel 40`, () => {
      expect(splitEntry(rechnung(forderung, konto, ust), kr).find((r) => r.contraAccount === konto)?.buKey).toBe("40");
    });
  }
  for (const [kr, forderung, konto] of [
    ["SKR03", "1400", "8827"],
    ["SKR03", "1400", "8828"],
    ["SKR03", "1400", "8829"],
    ["SKR04", "1200", "4844"],
    ["SKR04", "1200", "4848"],
    ["SKR04", "1200", "4849"],
  ] as const) {
    it(`${kr} ${konto} ohne Steuer: kein BU-Schlüssel, die Automatik ordnet die Kennzahl zu`, () => {
      expect(splitEntry(rechnung(forderung, konto, null), kr).find((r) => r.contraAccount === konto)?.buKey).toBe("");
    });
  }
});

describe("Verkauf einer Anlage ohne Verkaufskonto bei DATEV (#2022)", () => {
  // Zu 7 %, steuerfrei nach § 4 Nr. 8 ff., § 13b, Drittland und nicht steuerbar bleibt der Erlös auf dem normalen
  // Erlöskonto mit Automatik (DATEV-Kontenrahmen 2026): 8829/4849 hätte keine und brächte in DATEV keine Kennzahl.
  const verkauf = (kr: "SKR03" | "SKR04", treatment: TaxTreatment, rate: 700 | 0) => {
    const totals = computeInvoiceTotals([{ quantity: 1000, unitPrice: 40_000, taxRate: rate }]);
    const lines = invoicePosting(totals, kr, "soll", treatment, true).map(({ account, debit, credit }) => ({ account, debit, credit }));
    return splitEntry({ date: "2026-10-15", description: "Rechnung RE-2 · Kamera", voucher: "RE-2", locked: true, lines }, kr);
  };
  for (const [kr, konto] of [
    ["SKR03", "8100"],
    ["SKR04", "4100"],
  ] as const) {
    it(`${kr} steuerfrei: auf ${konto} ohne BU-Schlüssel, die Automatik ordnet die Kennzahl zu`, () => {
      const row = verkauf(kr, "steuerfrei", 0).find((r) => r.contraAccount === konto);
      expect(row?.buKey).toBe("");
    });
  }
  for (const [kr, konto] of [
    ["SKR03", "8300"],
    ["SKR04", "4300"],
  ] as const) {
    it(`${kr} 7 %: auf ${konto} mit BU 40 wie jede Rechnung zu 7 %`, () => {
      expect(verkauf(kr, "regulaer", 700).find((r) => r.contraAccount === konto)?.buKey).toBe("40");
    });
  }
});

describe("Rechnung zu 0 % nach § 12 Abs. 3 UStG (#3407)", () => {
  // DATEV-Kontenrahmen 2026 (Art.-Nr. 11174/11175): 8290 bzw. 4290 „Erlöse 0 % USt“ sind AM-Konten ohne Steuer; wie bei
  // 8120/8125 bzw. 4120/4125 ordnet die Automatik nur die Kennzahl zu.
  for (const [kr, konto] of [
    ["SKR03", "8290"],
    ["SKR04", "4290"],
  ] as const) {
    it(`${kr} auf ${konto} ohne BU-Schlüssel`, () => {
      const totals = computeInvoiceTotals([{ quantity: 1000, unitPrice: 400_000, taxRate: 0 }]);
      const lines = invoicePosting(totals, kr, "soll", "regulaer", true).map(({ account, debit, credit }) => ({ account, debit, credit }));
      const rows = splitEntry({ date: "2026-10-15", description: "Rechnung RE-3 · Speicher", voucher: "RE-3", locked: true, lines }, kr);
      expect(rows.find((r) => r.contraAccount === konto)?.buKey).toBe("");
    });
  }
});

describe("Belegfeld 1 im Zeichensatz von DATEV (#675)", () => {
  // DATEV „ASCII-Import: Feldbeschreibungen für Standardformate“, Dok.-Nr. 1003221, Stand 13.08.2026, Feld 11: Ziffern,
  // Buchstaben und $ & % * + - /; unzulässig sind „insbesondere Leerzeichen, Umlaute, Punkt, Komma, Semikolon und Doppelpunkt“
  const buchung = (voucher: string, description: string, date = "2026-09-01"): DatevExportEntry => ({
    date,
    description,
    voucher,
    locked: true,
    lines: [
      { account: "1400", debit: 11_900, credit: 0 },
      { account: "8400", debit: 0, credit: 11_900 },
    ],
  });
  const zahlung = (voucher: string): DatevExportEntry => ({
    date: "2026-09-20",
    description: `Zahlung ${voucher}`,
    voucher,
    locked: true,
    lines: [
      { account: "1200", debit: 11_900, credit: 0 },
      { account: "1400", debit: 0, credit: 11_900 },
    ],
  });
  const belegfelder = (list: DatevExportEntry[]) => parseDatevBuchungsstapel(buildDatevBuchungsstapel(header, list).bytes).bookings.map((b) => b.voucherField1);

  it("ersetzt den Punkt durch einen Bindestrich, in Rechnung und Zahlung gleich", () => {
    const list = [buchung("RE.2026.001", "Rechnung RE.2026.001"), zahlung("RE.2026.001")];
    expect(belegfelder(list)).toEqual(["RE-2026-001", "RE-2026-001"]);
    expect(buildDatevBuchungsstapel(header, list).warnings).toEqual([]);
  });

  it("entfernt Umlaute und Leerzeichen, ersetzt Punkte und kürzt danach auf 36 Zeichen", () => {
    const voucher = "RÜ.Müller 2026.0001.Nachzahlung.Grundsteuer";
    expect(belegfelder([buchung(voucher, "Rechnung"), zahlung(voucher)])).toEqual([
      "R-Mller2026-0001-Nachzahlung-Grundst",
      "R-Mller2026-0001-Nachzahlung-Grundst",
    ]);
  });

  it("lässt die erlaubten Sonderzeichen stehen", () => {
    expect(belegfelder([buchung("A$1&2%3*4+5-6/7", "Rechnung")])).toEqual(["A$1&2%3*4+5-6/7"]);
  });

  it("warnt, wenn zwei verschiedene Nummern dasselbe Belegfeld 1 ergeben", () => {
    const { warnings } = buildDatevBuchungsstapel(header, [buchung("RE.1", "Rechnung RE.1"), zahlung("RE.1"), buchung("RE-1", "Beleg RE-1")]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("„RE.1“");
    expect(warnings[0]).toContain("„RE-1“");
  });

  it("warnt auch, wenn erst das Kürzen auf 36 Zeichen zwei Nummern gleich macht", () => {
    const lang = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const { warnings } = buildDatevBuchungsstapel(header, [buchung(`${lang}-1`, "Rechnung 1"), buchung(`${lang}-2`, "Rechnung 2")]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`„${lang}-1“`);
    expect(warnings[0]).toContain(`„${lang}-2“`);
  });
});

// Die Liste der Automatikkonten steht für sich; ein früheres Konto (kontenaenderungen.ts in @haben/core) muss dort stehen
// wie sein heutiges, sonst rechnete DATEV aus Bestandsbuchungen die Steuer ein zweites Mal heraus (SKR04 4630 neben 4610)
describe("Automatikkonten und frühere Konten", () => {
  it.each((["SKR03", "SKR04"] as const).flatMap((kr) => gleichgestellteKonten(kr).map((f) => [kr, f.konto, f.heute] as const)))(
    "%s %s hebt die Automatik auf wie %s",
    (kr, frueher, heute) => {
      expect(DATEV_AUTOMATIC_ACCOUNTS[kr].has(frueher)).toBe(DATEV_AUTOMATIC_ACCOUNTS[kr].has(heute));
    },
  );
});

describe("Notiz im Buchungstext (#2438)", () => {
  const buchung = (description: string, note?: string): DatevExportEntry => ({
    date: "2026-10-07",
    description,
    note,
    voucher: "",
    locked: false,
    lines: [
      { account: "1200", debit: 0, credit: 9_000 },
      { account: "4970", debit: 9_000, credit: 0 },
    ],
  });
  const text = (entry: DatevExportEntry) => parseDatevBuchungsstapel(buildDatevBuchungsstapel(header, [entry]).bytes).bookings[0]!.text;

  it("hängt die Notiz mit „ · “ an", () => {
    expect(text(buchung("Bankgebühren · Hausbank", "Auslandsgebühr"))).toBe("Bankgebühren · Hausbank · Auslandsgebühr");
  });

  it("kürzt zuerst den Buchungstext, damit die Notiz ganz bleibt", () => {
    const lang = "Aufladung Guthaben: Sonstiger Aufwand · Beispiel Mobilfunk Nordlicht";
    expect(text(buchung(lang, "Kampagne Herbst"))).toBe(`${lang.slice(0, 42)} · Kampagne Herbst`);
  });

  it("behält vom Buchungstext mindestens 30 Zeichen, auch bei langer Notiz", () => {
    const lang = "Aufladung Guthaben: Sonstiger Aufwand · Beispiel Mobilfunk Nordlicht";
    const note = "Werbebudget für die Kampagne im Herbst und Winter";
    expect(text(buchung(lang, note))).toBe(`${lang.slice(0, 30)} · ${note.slice(0, 27)}`);
  });

  it("gibt der Notiz den Platz, den ein kurzer Buchungstext übrig lässt", () => {
    const note = "x".repeat(80);
    expect(text(buchung("Privat", note))).toBe(`Privat · ${"x".repeat(51)}`);
  });
});
