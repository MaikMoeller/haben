import { describe, expect, it } from "vitest";
import { planBasis, planVorbelegung, type PlanIst, type PlanVorgaben } from "./bwa-plan-vorbelegung.ts";
import type { PlanKostenart } from "./bwa-plan.ts";

/* Vorbelegung des Plans (#1611). Alle Beträge und Namen sind erfunden. */

const VORGABEN: PlanVorgaben = {
  basis: { von: "2026-01-01", bis: "2026-12-31" },
  jahr: { von: "2027-01-01", bis: "2027-12-31" },
  verteilung: "saisonal",
  regler: 0,
  reglerJeKostenart: {},
};
const ist = (kostenart: PlanKostenart, datum: string, betrag: number, name?: string): PlanIst => ({
  kostenart,
  datum,
  betrag,
  partner: name ? { schluessel: name.toLowerCase(), id: `id-${name}`, name } : null,
});
const monate = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const jedenMonat = (kostenart: PlanKostenart, betrag: number, name?: string) => monate.map((m) => ist(kostenart, `2026-${m}-15`, betrag, name));
const summe = (betraege: readonly (number | null)[] | null) => (betraege ?? []).reduce<number>((s, b) => s + (b ?? 0), 0);
const kurz = (posten: readonly PlanIst[], vorgaben: Partial<PlanVorgaben> = {}) =>
  planVorbelegung(posten, { ...VORGABEN, ...vorgaben }).map((z) => [z.kostenart, z.bezeichnung, z.ausgenommen, summe(z.betraege)]);

describe("Vorbelegung aus dem Ist", () => {
  it("je Kostenart eine Zeile, saisonal in denselben Kalendermonaten, die Basis bleibt auf den Cent", () => {
    const zeilen = planVorbelegung([ist("erloese", "2026-03-10", 100_040), ist("erloese", "2026-07-01", 300_000), ist("raum", "2026-07-31", 50_000)], VORGABEN);
    expect(zeilen.map((z) => [z.kostenart, z.herkunft, z.herkunftId, z.ausgenommen])).toEqual([
      ["erloese", "vorjahr", null, null],
      ["raum", "vorjahr", null, null],
    ]);
    expect(zeilen[0]!.basis).toEqual([0, 0, 100_040, 0, 0, 0, 300_000, 0, 0, 0, 0, 0]);
    expect(zeilen[0]!.betraege.map((b) => b !== 0)).toEqual(zeilen[0]!.basis!.map((b) => b !== 0));
    expect(summe(zeilen[0]!.betraege)).toBe(400_000);
  });

  it("Regler gesamt und je Kostenart; gleichmäßig verteilt", () => {
    const posten = [...jedenMonat("erloese", 100_000), ist("raum", "2026-02-01", 120_000)];
    expect(kurz(posten, { regler: 500, reglerJeKostenart: { raum: -1_000 } })).toEqual([
      ["erloese", "", null, 1_260_000],
      ["raum", "", null, 108_000],
    ]);
    const [, raum] = planVorbelegung(posten, { ...VORGABEN, verteilung: "gleichmaessig" });
    expect(raum!.betraege).toEqual(monate.map(() => 10_000));
  });

  it("letzte zwölf Monate über den Jahreswechsel landen in ihrem Kalendermonat, außerhalb zählt nichts", () => {
    const basis = { von: "2025-12-01", bis: "2026-11-30" };
    const [zeile] = planVorbelegung(
      [ist("raum", "2025-11-30", 99_900), ist("raum", "2025-12-01", 10_000), ist("raum", "2026-11-30", 20_000), ist("raum", "2026-12-01", 99_900)],
      { ...VORGABEN, basis },
    );
    expect(zeile!.basis).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20_000, 10_000]);
  });

  it("kürzere Basis nach der Gründung: Fehlende Monate bekommen den Durchschnitt, Einmaliges nicht", () => {
    const basis = { von: "2026-09-01", bis: "2026-12-31" };
    const posten = [...["09", "10", "11", "12"].map((m) => ist("raum", `2026-${m}-01`, 40_000)), ist("werbeReise", "2026-10-05", 90_000, "Messe")];
    const zeilen = planVorbelegung(posten, { ...VORGABEN, basis });
    expect(zeilen[0]!.basis).toEqual(monate.map(() => 40_000));
    expect(zeilen[1]!.basis).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 90_000, 0, 0]);
  });

  it("Basis aus einem einzigen Monat: Nichts gilt als einmalig, nur weil es noch keinen zweiten Monat gibt", () => {
    const basis = { von: "2026-11-01", bis: "2026-11-30" };
    expect(kurz([ist("raum", "2026-11-03", 80_000, "Hafen Immobilien")], { basis })).toEqual([["raum", "", null, 960_000]]);
  });

  it("80.000 Buchungen einer Kostenart rechnet er in Sekundenbruchteilen, die Laufzeit wächst nicht mit dem Quadrat", () => {
    // Quadratisch wären es rund 30 Sekunden, weit über der Zeitgrenze eines Tests
    const posten = Array.from({ length: 80_000 }, (_, i) => ist("erloese", `2026-${monate[i % 12]}-15`, 100, "Kunde"));
    expect(kurz(posten)).toEqual([["erloese", "", null, 8_000_000]]);
  });

  it("Rumpfjahr als Planjahr nimmt nur seine Monate", () => {
    const [zeile] = planVorbelegung(jedenMonat("raum", 40_000), { ...VORGABEN, jahr: { von: "2027-10-01", bis: "2027-12-31" } });
    expect(zeile!.betraege).toEqual([40_000, 40_000, 40_000]);
  });

  it("ohne Ist keine Zeilen, auch nicht, wenn sich alles aufhebt", () => {
    expect(kurz([])).toEqual([]);
    expect(kurz([ist("raum", "2026-02-01", 5_000, "Lager"), ist("raum", "2026-02-20", -5_000, "Lager")])).toEqual([]);
  });
});

describe("Einmaliges", () => {
  const AUSREISSER = "Nur in einem Monat und mehr als ein Viertel der Kostenart";

  it("ein Partner in nur einem Monat mit mehr als einem Viertel; genau ein Viertel zählt mit", () => {
    const laufend = jedenMonat("werbeReise", 25_000);
    expect(kurz([...laufend, ist("werbeReise", "2026-05-04", 100_000, "Messe")])).toEqual([["werbeReise", "", null, 400_000]]);
    expect(kurz([...laufend, ist("werbeReise", "2026-05-04", 60_000, "Messe"), ist("werbeReise", "2026-05-20", 40_100, "Messe")])).toEqual([
      ["werbeReise", "", null, 300_000],
      ["werbeReise", "Messe", AUSREISSER, 100_100],
    ]);
  });

  it("kürzt einen langen Namen aus dem Kontoauszug auf das, was der Plan speichert", () => {
    const einmal = kurz([...jedenMonat("werbeReise", 25_000), ist("werbeReise", "2026-05-04", 200_000, "Messe ".repeat(50))])[1]!;
    expect(einmal[1]).toHaveLength(200);
  });

  it("derselbe Betrag in zwei Monaten oder ohne Partner bleibt im Rest", () => {
    const laufend = jedenMonat("werbeReise", 10_000);
    expect(kurz([...laufend, ist("werbeReise", "2026-05-04", 50_000, "Messe"), ist("werbeReise", "2026-06-04", 50_000, "Messe")])).toHaveLength(1);
    expect(kurz([...laufend, ist("werbeReise", "2026-05-04", 100_000)])).toHaveLength(1);
  });

  it("nach einem Storno im selben Monat zählt nur der andere Monat", () => {
    const posten = [ist("raum", "2026-02-01", 70_000, "Lager"), ist("raum", "2026-03-01", 9_000, "Lager"), ist("raum", "2026-03-02", -9_000, "Lager")];
    expect(kurz([...jedenMonat("raum", 10_000), ...posten])[1]).toEqual(["raum", "Lager", AUSREISSER, 70_000]);
  });

  it("Skonto im Folgemonat macht aus einer einmaligen Ausgabe keine laufende", () => {
    const messe = [ist("werbeReise", "2026-05-28", 90_000, "Messe"), ist("werbeReise", "2026-06-05", -1_800, "Messe")];
    expect(kurz([...jedenMonat("werbeReise", 10_000), ...messe])[1]).toEqual(["werbeReise", "Messe", AUSREISSER, 88_200]);
  });

  it("Erstattung: übers Jahr negativ beim selben Partner; mindert die Kostenart nicht", () => {
    const posten = [...jedenMonat("versicherungen", 10_000, "Allgemeine"), ist("versicherungen", "2026-08-01", -30_000, "Alt-Versicherer")];
    expect(kurz(posten)).toEqual([
      ["versicherungen", "", null, 120_000],
      ["versicherungen", "Alt-Versicherer", "Erstattung", -30_000],
    ]);
    // Erstattet derselbe Partner weniger, als er bekommen hat, bleibt es bei dem, was übrig ist
    expect(kurz([...jedenMonat("versicherungen", 10_000, "Allgemeine"), ist("versicherungen", "2026-08-01", -30_000, "Allgemeine")])).toEqual([
      ["versicherungen", "", null, 90_000],
    ]);
  });

  it("die Erstattung zählt nicht zum Viertel", () => {
    const posten = [...jedenMonat("raum", 10_000), ist("raum", "2026-04-01", 41_000, "Lager"), ist("raum", "2026-08-01", -90_000, "Vermieter alt")];
    // 41.000 von 161.000 sind gut ein Viertel; mit der Erstattung wären es 41.000 von 71.000
    expect(kurz(posten)[2]).toEqual(["raum", "Lager", AUSREISSER, 41_000]);
    expect(kurz([...jedenMonat("raum", 10_000), ist("raum", "2026-04-01", 39_000, "Lager"), ist("raum", "2026-08-01", -90_000, "Vermieter alt")])).toEqual([
      ["raum", "", null, 159_000],
      ["raum", "Vermieter alt", "Erstattung", -90_000],
    ]);
  });

  it("Restbuchwert je Anlage und Neutrales gesammelt; nichts davon zählt", () => {
    const anlage = { schluessel: "a", id: "id-anlage", name: "Transporter" };
    const posten: PlanIst[] = [
      { ...ist("neutralAufwand", "2026-06-30", 250_000), restbuchwert: anlage },
      ist("neutralAufwand", "2026-03-01", 8_000, "Kunde"),
      ist("neutralErtrag", "2026-06-30", 300_000, "Käufer"),
    ];
    expect(planVorbelegung(posten, VORGABEN).map((z) => [z.kostenart, z.herkunftId, z.bezeichnung, z.ausgenommen, summe(z.betraege)])).toEqual([
      ["neutralAufwand", "id-anlage", "Transporter", "Restbuchwert einer Anlage", 250_000],
      ["neutralAufwand", null, "", "Betriebs- oder periodenfremd", 8_000],
      ["neutralErtrag", null, "", "Betriebs- oder periodenfremd", 300_000],
    ]);
  });
});

describe("Basis der Vorbelegung", () => {
  const VORJAHR = { von: "2025-01-01", bis: "2025-12-31" };
  const LETZTE = { von: "2025-05-01", bis: "2026-04-30", art: "letzteMonate" };

  it.each([
    ["volles Vorjahr", VORJAHR, "2026-05-10", "2024-03-15", { ...VORJAHR, art: "vorjahr" }],
    ["Beginn mitten im ersten Monat des Vorjahres", VORJAHR, "2026-05-10", "2025-01-20", { ...VORJAHR, art: "vorjahr" }],
    ["Vorjahr erst ab Februar belegt", VORJAHR, "2026-05-10", "2025-02-01", LETZTE],
    ["Vorjahr läuft noch, auch am letzten Tag", { von: "2025-06-01", bis: "2026-05-31" }, "2026-05-31", "2020-01-01", LETZTE],
    ["Vorjahr ist ein Rumpfjahr", { von: "2025-10-01", bis: "2025-12-31" }, "2026-05-10", "2020-01-01", LETZTE],
    ["kein Vorjahr", null, "2026-05-10", "2026-02-11", { von: "2026-02-01", bis: "2026-04-30", art: "letzteMonate" }],
    ["im ersten Monat", null, "2026-05-10", "2026-05-02", null],
    ["ohne Buchung", VORJAHR, "2026-05-10", null, null],
  ])("%s", (_, vorjahr, heute, beginn, erwartet) => {
    expect(planBasis(vorjahr, heute, beginn)).toEqual(erwartet);
  });
});
