import { describe, expect, it } from "vitest";
import type { PlanZeile } from "./bwa-plan-zeilen.ts";
import { planSteuersatz, planSteuersatzWaehlbar, planwertePosten, type PlanDeckung, type PlanwerteEingabe } from "./liquiditaet-planwerte.ts";

/* Rest des Plans in der Liquiditätsvorschau (#3933). Alle Beträge sind erfunden. */

const REGELN = { kleinunternehmer: false, ohneVorsteuerabzug: false };
const zeile = (kostenart: PlanZeile["kostenart"], betrag: number, over: Partial<PlanZeile> = {}): PlanZeile => ({
  ...{ kostenart, herkunft: "vorjahr", herkunftId: null, bezeichnung: "", basis: [betrag, betrag], betraege: [betrag, betrag], ausgenommen: null },
  ...over,
});
const vertrag = (kostenart: PlanZeile["kostenart"], betrag: number) => zeile(kostenart, betrag, { herkunft: "dauerbeleg", herkunftId: "vertrag", basis: null });
const gedeckt = (kostenart: PlanDeckung["kostenart"], datum: string, betrag: number, vertrag: string | null = null): PlanDeckung => ({
  kostenart,
  datum,
  betrag,
  vertrag,
});

const posten = (zeilen: PlanZeile[], over: Partial<PlanwerteEingabe> = {}) =>
  planwertePosten({
    ...{ jahr: 2027, zeilen, monate: ["2027-01-01", "2027-02-01"], gedeckt: [], heute: "2027-01-12", bundesland: "BY", regeln: () => REGELN },
    ...over,
  });
const kurz = (...args: Parameters<typeof posten>) => posten(...args).map((p) => [p.datum, p.richtung, p.betrag, p.steuer?.betrag ?? 0]);

describe("planwertePosten (#3933)", () => {
  it("setzt den Plan brutto und geschätzt auf den letzten Werktag des Monats", () => {
    expect(posten([zeile("erloese", 100_000)])[0]).toEqual({
      ...{ datum: "2027-01-29", betrag: 119_000, richtung: "ein", sicherheit: "geschaetzt" },
      text: "Umsatzerlöse, Rest für Januar 2027",
      quelle: { art: "planeinnahme", id: "2027-erloese" },
      steuer: { betrag: 19_000, datum: "2027-01-29" },
    });
    expect(kurz([zeile("kfz", 10_000), zeile("versicherungen", 5_000)], { monate: ["2027-02-01"] })).toEqual([
      ["2027-02-26", "aus", 5_000, 0],
      ["2027-02-26", "aus", 11_900, -1_900],
    ]);
  });

  it("zieht ab, was andere Quellen im selben Monat und derselben Kostenart bringen", () => {
    const g = [gedeckt("raum", "2027-01-03", 30_000), gedeckt("raum", "2027-02-01", 70_000), gedeckt("kfz", "2027-01-05", 99_000)];
    expect(kurz([zeile("raum", 50_000)], { gedeckt: g })).toEqual([["2027-01-29", "aus", 20_000, 0]]);
  });

  it("lässt geplante Verträge außen vor: Ihr Betrag kommt nie dazu, und ihre Zahlungen decken nur sie selbst", () => {
    const plan = [vertrag("raum", 80_000), zeile("raum", 20_000)];
    // Der Vertrag zahlt wie geplant, ist teurer geworden oder zahlt nicht vom Konto (beendet, privat)
    for (const betrag of [80_000, 90_000, 0])
      expect(kurz(plan, { monate: ["2027-02-01"], gedeckt: [gedeckt("raum", "2027-02-03", betrag, "vertrag")] })).toEqual([["2027-02-26", "aus", 20_000, 0]]);
    expect(posten([vertrag("raum", 80_000)])).toEqual([]);
  });

  it("ein Vertrag ohne Zahlung verdeckt nicht, was andere Belege schon decken", () => {
    const plan = [vertrag("raum", 80_000), zeile("raum", 20_000)];
    expect(posten(plan, { monate: ["2027-02-01"], gedeckt: [gedeckt("raum", "2027-02-03", 20_000)] })).toEqual([]);
  });

  it("ein Vertrag, der erst im Folgemonat zahlt, nimmt dort nichts von der Schätzung", () => {
    const quartal = zeile("erloese", 0, { herkunft: "wiederkehrend", herkunftId: "vertrag", basis: null, betraege: [300_000, 0] });
    const plan = [quartal, zeile("erloese", 400_000, { steuersatz: 0 })];
    expect(kurz(plan, { gedeckt: [gedeckt("erloese", "2027-02-10", 300_000, "vertrag")] }).map((p) => p[2])).toEqual([400_000, 400_000]);
  });

  it("ein geplanter Vertrag nimmt auch in einer anderen Kostenart nichts von der Schätzung", () => {
    const plan = [vertrag("raum", 80_000), zeile("werbeReise", 20_000, { steuersatz: 0 })];
    expect(kurz(plan, { monate: ["2027-02-01"], gedeckt: [gedeckt("werbeReise", "2027-02-03", 80_000, "vertrag")] })).toEqual([
      ["2027-02-26", "aus", 20_000, 0],
    ]);
  });

  it("ein beim Planen pausierter Vertrag, der wieder zahlt, nimmt nichts von der Schätzung", () => {
    const pausiert = { ...vertrag("raum", 80_000), basis: Array<number>(2).fill(80_000), ausgenommen: "Dauerbeleg pausiert" };
    expect(kurz([pausiert, zeile("raum", 20_000)], { monate: ["2027-02-01"], gedeckt: [gedeckt("raum", "2027-02-03", 80_000, "vertrag")] })).toEqual([
      ["2027-02-26", "aus", 20_000, 0],
    ]);
  });

  it("ein übernommener beendeter Vertrag, der doch zahlt, zählt nicht doppelt", () => {
    const uebernommen = { ...vertrag("raum", 80_000), basis: Array<number>(2).fill(80_000) };
    expect(posten([uebernommen], { monate: ["2027-02-01"], gedeckt: [gedeckt("raum", "2027-02-03", 80_000, "vertrag")] })).toEqual([]);
  });

  it("ein Vertrag, den der Plan nicht kennt, geht von der Schätzung ab", () => {
    expect(kurz([zeile("raum", 50_000)], { monate: ["2027-02-01"], gedeckt: [gedeckt("raum", "2027-02-03", 30_000, "neu")] })).toEqual([
      ["2027-02-26", "aus", 20_000, 0],
    ]);
  });

  it("nimmt einen übernommenen beendeten Vertrag wie jede Schätzung", () => {
    const beendet = zeile("raum", 80_000, { herkunft: "dauerbeleg", herkunftId: "alt" });
    expect(kurz([beendet], { monate: ["2027-02-01"] })).toEqual([["2027-02-26", "aus", 80_000, 0]]);
    expect(posten([{ ...beendet, ausgenommen: "Dauerbeleg beendet" }])).toEqual([]);
  });

  it("von Hand meint alles in der Kostenart, auch die Verträge", () => {
    const hand = zeile("raum", 0, { herkunft: "hand", basis: null, betraege: [100_000, null] });
    expect(kurz([vertrag("raum", 80_000), hand], { gedeckt: [gedeckt("raum", "2027-01-05", 80_000, "vertrag")] })).toEqual([["2027-01-29", "aus", 20_000, 0]]);
  });

  it("von Hand in einer Kostenart ändert an den Verträgen einer anderen nichts", () => {
    const hand = zeile("werbeReise", 0, { herkunft: "hand", basis: null, betraege: [10_000, null] });
    const plan = [vertrag("raum", 80_000), zeile("raum", 20_000), hand];
    expect(kurz(plan, { monate: ["2027-01-01"], gedeckt: [gedeckt("raum", "2027-01-05", 80_000, "vertrag")] })).toEqual([
      ["2027-01-29", "aus", 20_000, 0],
      ["2027-01-29", "aus", 11_900, -1_900],
    ]);
  });

  it("von Hand ersetzt die übrigen Herkünfte des Monats, auch mit 0", () => {
    const hand = zeile("raum", 0, { herkunft: "hand", basis: null, betraege: [0, null] });
    expect(
      kurz([vertrag("raum", 80_000), zeile("raum", 20_000), hand], {
        gedeckt: [gedeckt("raum", "2027-01-05", 80_000, "vertrag"), gedeckt("raum", "2027-02-03", 80_000, "vertrag")],
      }),
    ).toEqual([["2027-02-26", "aus", 20_000, 0]]);
  });

  it("lässt weg, wobei kein Geld fließt oder was die Vorschau selbst rechnet", () => {
    const ohne = ["abschreibungen", "eigenleistungen", "sonstigeErloese", "neutralAufwand", "neutralErtrag", "ertragsteuern"] as const;
    expect(posten(ohne.map((k) => zeile(k, 10_000)))).toEqual([]);
  });

  it("mindert die sonstigen Kosten um die verrechneten kalkulatorischen, denen keine Zahlung folgt", () => {
    const plan = [zeile("sonstigeKosten", 50_000), zeile("kalkulatorisch", 30_000)];
    expect(kurz(plan, { monate: ["2027-02-01"] })).toEqual([["2027-02-26", "aus", 23_800, -3_800]]);
  });

  it("beginnt im laufenden Monat, nach dem letzten Werktag heute", () => {
    // 31.01.2027 ist ein Sonntag
    expect(kurz([zeile("raum", 1_000)], { heute: "2027-01-31", monate: ["2026-12-01", "2027-01-01"] })).toEqual([["2027-01-31", "aus", 1_000, 0]]);
  });

  it("eine negative Schätzung kehrt die Richtung um und wächst durch Gedecktes nicht", () => {
    expect(kurz([zeile("kfz", -10_000)], { monate: ["2027-02-01"], gedeckt: [gedeckt("kfz", "2027-02-03", 5_000)] })).toEqual([
      ["2027-02-26", "ein", 11_900, 1_900],
    ]);
  });

  it("teilt die Steuer des Rests nach den Sätzen der Zeilen", () => {
    const plan = [zeile("erloese", 100_000), zeile("erloese", 100_000, { herkunftId: "k", steuersatz: 700 })];
    expect(kurz(plan, { monate: ["2027-02-01"] })).toEqual([["2027-02-26", "ein", 226_000, 26_000]]);
    expect(kurz(plan, { monate: ["2027-02-01"], gedeckt: [gedeckt("erloese", "2027-02-10", 100_000)] })).toEqual([["2027-02-26", "ein", 113_000, 13_000]]);
  });
});

describe("planSteuersatz (#3933)", () => {
  const satz = (kostenart: PlanZeile["kostenart"], steuersatz: number | null, over = {}) =>
    planSteuersatz({ kostenart, steuersatz: steuersatz as PlanZeile["steuersatz"] }, "2027-01-01", { ...REGELN, ...over });

  it("nimmt den gewählten Satz, sonst den der Kostenart", () => {
    expect([satz("erloese", null), satz("erloese", 700), satz("material", null), satz("raum", null), satz("raum", 1900)]).toEqual([1900, 700, 1900, 0, 1900]);
  });

  it("Kleinunternehmer haben keine Steuer, ohne Vorsteuerabzug nur Erlöse mit eigenem Satz", () => {
    const ku = { kleinunternehmer: true };
    expect([satz("erloese", 1900, ku), satz("material", 1900, ku)]).toEqual([0, 0]);
    const ohne = { ohneVorsteuerabzug: true };
    expect([satz("erloese", null, ohne), satz("erloese", 1900, ohne), satz("material", 1900, ohne)]).toEqual([0, 1900, 0]);
  });

  it("wählbar ist er nur, wo er etwas bewirkt", () => {
    expect(planSteuersatzWaehlbar(zeile("erloese", 1), REGELN)).toBe(true);
    expect(planSteuersatzWaehlbar(vertrag("raum", 1), REGELN)).toBe(false);
    expect(planSteuersatzWaehlbar(zeile("abschreibungen", 1), REGELN)).toBe(false);
    expect(planSteuersatzWaehlbar(zeile("erloese", 1), { ...REGELN, kleinunternehmer: true })).toBe(false);
    expect(planSteuersatzWaehlbar(zeile("kfz", 1), { ...REGELN, ohneVorsteuerabzug: true })).toBe(false);
  });
});
