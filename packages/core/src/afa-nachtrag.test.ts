import { describe, expect, it } from "vitest";
import { type AnlagenspiegelZeile, anlagenspiegelZeile } from "./anlagenspiegel.ts";
import { anlagenPosten, type BwaAnlagenJahr } from "./bwa-afa.ts";
import { assetIssues, depreciationSchedule, type ScheduleAsset, type ScheduleYear } from "./afa.ts";

/*
 * Nachträgliche Anschaffungskosten (#3938). Die Erwartungen sind von Hand gerechnet:
 * - H 7.3 EStH „Nachträgliche Anschaffungs- oder Herstellungskosten“ (BFH vom 25.11.1970, BStBl 1971 II S. 142): weitere
 *   AfA nach dem Buch- oder Restwert zuzüglich der nachträglichen Kosten
 * - R 7.4 Abs. 9 Satz 3 EStR: im Jahr der Entstehung, als wären sie zu Beginn des Jahres aufgewendet worden
 * - R 6.13 Abs. 4 EStR (GWG) und Abs. 5 Satz 2 und 3 EStR (Sammelposten)
 */

const LINEAR: ScheduleAsset = { acquisitionDate: "2025-07-10", cost: 300_000, method: "linear", usefulLifeMonths: 60 };
const kurz = (rows: ScheduleYear[]) => rows.map((r) => [r.year, r.opening, r.addition, r.depreciation, r.closing]);
const abgeschrieben = (rows: ScheduleYear[]) => rows.reduce((s, r) => s + r.depreciation, 0);

describe("linear", () => {
  it("verteilt Buchwert und nachträgliche Kosten ab Jahresbeginn auf die Restnutzungsdauer, frühere Jahre bleiben", () => {
    const rows = depreciationSchedule({ ...LINEAR, additions: [{ date: "2026-11-12", amount: 60_000 }] });
    // 2026: (2.700 € + 600 €) × 12 / 54 Monate
    expect(kurz(rows)).toEqual([
      [2025, 0, 300_000, 30_000, 270_000],
      [2026, 270_000, 60_000, 73_333, 256_667],
      [2027, 256_667, 0, 73_334, 183_333],
      [2028, 183_333, 0, 73_333, 110_000],
      [2029, 110_000, 0, 73_333, 36_667],
      [2030, 36_667, 0, 36_667, 0],
    ]);
    expect(rows[0]).toEqual(depreciationSchedule(LINEAR)[0]);
  });

  it("zählt Kosten im Jahr der Anschaffung wie die ursprünglichen", () => {
    expect(depreciationSchedule({ ...LINEAR, additions: [{ date: "2025-12-31", amount: 60_000 }] })).toEqual(
      depreciationSchedule({ ...LINEAR, cost: 360_000 }),
    );
  });

  it("mehrere Ergänzungen, auch zwei im selben Jahr und unsortiert, gehen auf den Cent auf", () => {
    const additions = [
      { date: "2028-02-01", amount: 9_999 },
      { date: "2026-11-12", amount: 60_000 },
      { date: "2026-01-02", amount: 1 },
    ];
    const rows = depreciationSchedule({ ...LINEAR, additions });
    expect(rows.map((r) => r.addition)).toEqual([300_000, 60_001, 0, 9_999, 0, 0]);
    expect(abgeschrieben(rows)).toBe(370_000);
    expect(rows.at(-1)).toMatchObject({ year: 2030, closing: 0 });
  });

  it("bucht beim Abgang den Restbuchwert samt nachträglichen Kosten aus", () => {
    const rows = depreciationSchedule({ ...LINEAR, additions: [{ date: "2026-03-01", amount: 60_000 }], disposalDate: "2026-06-30" });
    // 3.300 € × 6 / 54 = 366,67 €
    expect(rows[1]).toMatchObject({ year: 2026, addition: 60_000, depreciation: 36_667, disposal: 293_333, closing: 0 });
  });

  it("lässt mit Erinnerungswert 1 € stehen", () => {
    const rows = depreciationSchedule({ ...LINEAR, memoValue: true, additions: [{ date: "2026-11-12", amount: 60_000 }] }, 2032);
    expect(rows.at(-1)).toMatchObject({ year: 2032, closing: 100 });
    expect(abgeschrieben(rows)).toBe(359_900);
  });

  it("übernommene Anlage: Restbuchwert der Übernahme zuzüglich der Kosten, auch im Jahr der Übernahme", () => {
    const uebernommen = { ...LINEAR, opening: { date: "2026-01-01", bookValue: 270_000 } };
    const nachtrag = [{ date: "2026-11-12", amount: 60_000 }];
    expect(depreciationSchedule({ ...uebernommen, additions: nachtrag })).toEqual(depreciationSchedule({ ...LINEAR, additions: nachtrag }).slice(1));
  });

  it("rechnet bei abweichendem Wirtschaftsjahr ab dessen Beginn", () => {
    // Wirtschaftsjahr ab Juli: 2026 läuft vom 1.7.2025 bis 30.6.2026, der November 2026 liegt in 2027
    const rows = depreciationSchedule({ ...LINEAR, beginnMonat: 7, additions: [{ date: "2026-11-12", amount: 60_000 }] });
    // 2027: (2.400 € + 600 €) / 4 Jahre
    expect(kurz(rows).slice(0, 2)).toEqual([
      [2026, 0, 300_000, 60_000, 240_000],
      [2027, 240_000, 60_000, 75_000, 225_000],
    ]);
  });
});

describe("degressiv", () => {
  const DEGRESSIV: ScheduleAsset = { acquisitionDate: "2026-01-05", cost: 1_000_000, method: "degressiv", usefulLifeMonths: 120, degressiveRate: 3_000 };

  it("wendet den Satz auf Buchwert und nachträgliche Kosten an, volle zwölf Monate", () => {
    const rows = depreciationSchedule({ ...DEGRESSIV, additions: [{ date: "2027-10-01", amount: 200_000 }] });
    expect(kurz(rows).slice(0, 3)).toEqual([
      [2026, 0, 1_000_000, 300_000, 700_000],
      [2027, 700_000, 200_000, 270_000, 630_000],
      [2028, 630_000, 0, 189_000, 441_000],
    ]);
    expect(abgeschrieben(rows)).toBe(1_200_000);
    expect(rows.at(-1)).toMatchObject({ year: 2035, closing: 0 });
  });

  it("nach dem Wechsel zur linearen AfA verteilt sie auf die Restnutzungsdauer", () => {
    const rows = depreciationSchedule({ ...DEGRESSIV, linearFromYear: 2027, additions: [{ date: "2027-10-01", amount: 200_000 }] });
    // (7.000 € + 2.000 €) / 9 Jahre
    expect(rows[1]).toMatchObject({ depreciation: 100_000, closing: 800_000 });
  });

  it("übernommene Anlage: Der Restbuchwert passt zum Plan ohne die späteren Kosten", () => {
    const rows = depreciationSchedule({
      ...DEGRESSIV,
      opening: { date: "2027-01-01", bookValue: 700_000 },
      additions: [{ date: "2027-10-01", amount: 200_000 }],
    });
    expect(kurz(rows)[0]).toEqual([2027, 700_000, 200_000, 270_000, 630_000]);
  });
});

describe("GWG und Sammelposten", () => {
  const GWG: ScheduleAsset = { acquisitionDate: "2025-03-01", cost: 70_000, method: "gwg", usefulLifeMonths: null };
  const SAMMEL: ScheduleAsset = { ...GWG, method: "sammelposten" };

  it("GWG: in einem späteren Jahr sofort in voller Höhe, ohne Grenze (R 6.13 Abs. 4 EStR)", () => {
    const rows = depreciationSchedule({ ...GWG, additions: [{ date: "2027-05-01", amount: 90_000 }] });
    expect(kurz(rows)).toEqual([
      [2025, 0, 70_000, 70_000, 0],
      [2027, 0, 90_000, 90_000, 0],
    ]);
  });

  it("Sammelposten: eigene fünf Jahre ab dem Jahr der Kosten (R 6.13 Abs. 5 EStR)", () => {
    const rows = depreciationSchedule({ ...SAMMEL, additions: [{ date: "2027-05-01", amount: 50_000 }] });
    expect(kurz(rows)).toEqual([
      [2025, 0, 70_000, 14_000, 56_000],
      [2026, 56_000, 0, 14_000, 42_000],
      [2027, 42_000, 50_000, 24_000, 68_000],
      [2028, 68_000, 0, 24_000, 44_000],
      [2029, 44_000, 0, 24_000, 20_000],
      [2030, 20_000, 0, 10_000, 10_000],
      [2031, 10_000, 0, 10_000, 0],
    ]);
  });

  it("Sammelposten: auch nach Ablauf der ersten fünf Jahre", () => {
    const rows = depreciationSchedule({ ...SAMMEL, additions: [{ date: "2031-05-01", amount: 50_000 }] });
    expect(rows.map((r) => [r.year, r.depreciation]).slice(-6)).toEqual([
      [2029, 14_000],
      [2031, 10_000],
      [2032, 10_000],
      [2033, 10_000],
      [2034, 10_000],
      [2035, 10_000],
    ]);
  });
});

describe("was Haben nicht rechnet", () => {
  const issues = (asset: Partial<ScheduleAsset>, date: string) => assetIssues({ ...LINEAR, ...asset, additions: [{ date, amount: 10_000 }] }).join(" ");

  it.each([
    ["vor der Anschaffung", {}, "2025-07-09", /vor der Anschaffung/],
    ["vor dem ersten Tag in Haben", { opening: { date: "2026-01-01", bookValue: 270_000 } }, "2025-12-31", /vor dem ersten Tag in Haben/],
    ["nach dem Abgang", { disposalDate: "2026-06-30" }, "2026-07-01", /nach dem Abgang/],
    ["nach Ende der Nutzungsdauer", {}, "2030-07-01", /Nutzungsdauer .* abgelaufen/],
    ["Computer im Folgejahr", { method: "digital", usefulLifeMonths: null }, "2026-01-01", /einem Jahr Nutzungsdauer .* nur im Jahr der Anschaffung/],
    ["Elektro-AfA im Folgejahr", { method: "elektro", usefulLifeMonths: null }, "2026-01-01", /§ 7 Abs. 2a EStG/],
    ["Sonder-AfA", { specialDepreciation: [{ year: 2025, amount: 1_000 }] }, "2026-01-01", /Sonder-AfA/],
  ] as const)("%s", (_fall, asset, date, meldung) => {
    expect(issues(asset as Partial<ScheduleAsset>, date)).toMatch(meldung);
  });

  it("im letzten Monat der Nutzungsdauer und im Anschaffungsjahr von Computer und Elektrofahrzeug geht es", () => {
    expect(issues({}, "2030-06-30")).toBe("");
    expect(issues({ method: "digital", usefulLifeMonths: null }, "2025-12-31")).toBe("");
    expect(issues({ method: "elektro", usefulLifeMonths: null }, "2025-12-31")).toBe("");
    expect(assetIssues({ ...LINEAR, additions: [{ date: "2026-01-01", amount: 0 }] }).join()).toMatch(/positiv/);
  });
});

describe("Anlagenspiegel", () => {
  const zeile = (asset: ScheduleAsset, account: string, year: number): Partial<AnlagenspiegelZeile> | null => {
    const z = anlagenspiegelZeile("SKR03", { ...asset, account }, depreciationSchedule(asset, 2035), year);
    if (!z) return null;
    const { position: _position, ...rest } = z;
    return rest;
  };
  /** Buchwert am Jahresende aus dem Spiegel, wie ihn die Bilanz zeigt */
  const buchwert = (z: Partial<AnlagenspiegelZeile> | null) => (z ? z.akAnfang! + z.zugaenge! - z.abgaenge! - (z.afaAnfang! + z.afaJahr! - z.afaAbgaenge!) : 0);

  it("zeigt nachträgliche Kosten im Jahr als Zugang, danach in den Anschaffungskosten", () => {
    const asset: ScheduleAsset = { ...LINEAR, additions: [{ date: "2026-11-12", amount: 60_000 }] };
    expect(zeile(asset, "0490", 2026)).toEqual({ akAnfang: 300_000, zugaenge: 60_000, abgaenge: 0, afaAnfang: 30_000, afaJahr: 73_333, afaAbgaenge: 0 });
    expect(zeile(asset, "0490", 2027)).toMatchObject({ akAnfang: 360_000, zugaenge: 0, afaAnfang: 103_333 });
    expect(zeile({ ...asset, disposalDate: "2027-12-31" }, "0490", 2027)).toMatchObject({ abgaenge: 360_000, afaAbgaenge: 176_667 });
  });

  it.each([
    ["gwg", "0480"],
    ["sammelposten", "0485"],
    ["linear", "0490"],
  ] as const)("%s: Buchwert in jedem Jahr wie im Plan", (method, account) => {
    const asset: ScheduleAsset = {
      ...{ acquisitionDate: "2025-03-01", cost: 70_000, method, usefulLifeMonths: method === "linear" ? 60 : null },
      additions: [
        { date: "2025-10-01", amount: 5_000 },
        { date: "2027-05-01", amount: 50_000 },
      ],
    };
    const plan = depreciationSchedule(asset);
    for (let year = 2025; year <= 2032; year++) expect(buchwert(zeile(asset, account, year))).toBe(plan.find((r) => r.year === year)?.closing ?? 0);
  });
});

describe("BWA", () => {
  const JAHR: BwaAnlagenJahr = {
    ...{ id: "a", name: "Drucker", kind: "buero", method: "gwg", acquisitionDate: "2025-03-01", openingDate: null, disposalDate: null, usefulLifeMonths: null },
    ...{ jahr: 2025, gebucht: false, afa: 75_000, afaOhneHerabsetzung: 75_000, sonderAfa: 0, restbuchwert: 0, privatnutzung: [], entnahme: null },
    additions: [{ date: "2025-10-08", amount: 5_000 }],
  };
  const betraege = (a: BwaAnlagenJahr, gebucht?: number) => anlagenPosten(a, gebucht).map((p) => [p.datum, p.zeilen.gwg]);

  it("zeigt nachträgliche Kosten eines GWG in ihrem Monat, auch in einem späteren Jahr und nach dem Buchen", () => {
    const erstes = [
      ["2025-03-31", 70_000],
      ["2025-10-31", 5_000],
    ];
    expect(betraege(JAHR)).toEqual(erstes);
    expect(betraege({ ...JAHR, gebucht: true }, 75_000)).toEqual(erstes);
    expect(betraege({ ...JAHR, jahr: 2027, afa: 9_000, afaOhneHerabsetzung: 9_000, additions: [{ date: "2027-05-01", amount: 9_000 }] })).toEqual([
      ["2027-05-31", 9_000],
    ]);
  });
});
