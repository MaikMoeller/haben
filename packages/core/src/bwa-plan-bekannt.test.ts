import { describe, expect, it } from "vitest";
import { vorlagenTermine, type PlanQuelle } from "./bwa-plan-bekannt.ts";
import { planVorbelegung, type PlanIst, type PlanVorgaben } from "./bwa-plan-vorbelegung.ts";
import type { PlanKostenart } from "./bwa-plan.ts";

/* Bekannte Beträge im Plan (#1611): Dauerbelege, Vorlagen, Anlagen und Darlehen. Alle Beträge und Namen sind erfunden. */

const VORGABEN: PlanVorgaben = {
  basis: { von: "2026-01-01", bis: "2026-12-31" },
  jahr: { von: "2027-01-01", bis: "2027-12-31" },
  verteilung: "saisonal",
  regler: 0,
  reglerJeKostenart: {},
};
const MONATE = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const zaehler = { vorgang: 0 };
const ist = (kostenart: PlanKostenart, datum: string, betrag: number, name?: string, extra: Partial<PlanIst> = {}): PlanIst => ({
  kostenart,
  datum,
  betrag,
  partner: name ? { schluessel: name, id: `id-${name}`, name } : null,
  vorgang: `v${++zaehler.vorgang}`,
  ...extra,
});
const jedenMonat = (betrag: number, name?: string, extra: Partial<PlanIst> = {}, monate = MONATE) =>
  monate.map((m) => ist("raum", `2026-${m}-03`, betrag, name, extra));
const termine = (monate = MONATE) => monate.map((m) => `2027-${m}-03`);
const miete = (extra: Partial<PlanQuelle> = {}, monate = MONATE): PlanQuelle => ({
  ...{ herkunft: "dauerbeleg", id: "miete", bezeichnung: "Büromiete", ende: null, partner: "Hafen", termine: termine(monate) },
  posten: termine(monate).map((datum) => ({ kostenart: "raum", datum, betrag: 82_050 })),
  ...extra,
});
const summe = (betraege: readonly (number | null)[]) => betraege.reduce<number>((s, b) => s + (b ?? 0), 0);
const kurz = (posten: readonly PlanIst[], quellen: readonly PlanQuelle[], vorgaben: Partial<PlanVorgaben> = {}) =>
  planVorbelegung(posten, { ...VORGABEN, ...vorgaben }, quellen).map((z) => [z.herkunft, z.bezeichnung, z.ausgenommen, summe(z.betraege)]);

describe("Bekannte Beträge im Plan", () => {
  it("ein Dauerbeleg ersetzt seine Belege des Vorjahres, auf den Cent und ohne den Regler", () => {
    const zeilen = planVorbelegung([...jedenMonat(80_000, "Hafen", { quelle: "miete" }), ...jedenMonat(1_000)], { ...VORGABEN, regler: 1_000 }, [miete()]);
    expect(zeilen).toEqual([
      expect.objectContaining({ kostenart: "raum", herkunft: "vorjahr", betraege: MONATE.map(() => 1_100) }),
      {
        ...{ kostenart: "raum", herkunft: "dauerbeleg", herkunftId: "miete", bezeichnung: "Büromiete", basis: null, ausgenommen: null },
        betraege: MONATE.map(() => 82_050),
      },
    ]);
  });

  it("ohne Istbeträge der Kostenart steht das Bekannte allein, je Kostenart eine Zeile", () => {
    const quelle = miete({
      posten: [
        { kostenart: "versicherungen", datum: "2027-02-01", betrag: 300 },
        { kostenart: "raum", datum: "2027-02-01", betrag: 500 },
        { kostenart: "raum", datum: "2027-02-28", betrag: 500 },
      ],
    });
    const zeilen = planVorbelegung([], VORGABEN, [quelle]);
    expect(zeilen.map((z) => [z.kostenart, z.betraege[1], summe(z.betraege)])).toEqual([
      ["raum", 1_000, 1_000],
      ["versicherungen", 300, 300],
    ]);
  });

  it("Belege von vor dem Anlegen der Vorlage zählen nicht doppelt", () => {
    expect(
      kurz([...jedenMonat(80_000, "Hafen", {}, MONATE.slice(0, 9)), ...jedenMonat(80_000, "Hafen", { quelle: "miete" }, MONATE.slice(9))], [miete()]),
    ).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
  });

  it("andere Beträge, Partner und Kostenarten desselben Lieferanten bleiben im Rest", () => {
    const rest = [
      ist("raum", "2026-02-10", 60_000, "Hafen"), // unter 75 %
      ist("raum", "2026-02-11", 104_000, "Hafen"), // über 125 %
      ist("raum", "2026-02-12", 82_050, "Lagerhaus"),
      ist("werbeReise", "2026-02-13", 82_050, "Hafen"),
      ist("raum", "2026-02-14", 82_050),
    ];
    // Zwei Termine sind noch frei, es liegt also nicht an ihrer Zahl
    const zeilen = planVorbelegung([...jedenMonat(80_000, "Hafen", {}, MONATE.slice(0, 10)), ...rest], VORGABEN, [miete()]);
    expect(zeilen.filter((z) => z.herkunft === "vorjahr").map((z) => summe(z.basis!))).toEqual([60_000 + 104_000 + 82_050 + 82_050, 82_050]);
  });

  it("höchstens so viele Belege wie Termine: Ein zweiter Vertrag beim selben Lieferanten bleibt", () => {
    const zweiter = jedenMonat(90_000, "Hafen");
    expect(kurz([...zweiter, ...jedenMonat(82_000, "Hafen")], [miete()])).toEqual([
      ["vorjahr", "", null, 1_080_000],
      ["dauerbeleg", "Büromiete", null, 984_600],
    ]);
    // Verknüpfte Belege verbrauchen ihre Termine
    expect(kurz([...jedenMonat(82_050, "Hafen", { quelle: "miete" }), ...zweiter], [miete()])[0]).toEqual(["vorjahr", "", null, 1_080_000]);
  });

  it("Teilzahlungen eines Belegs zählen zusammen", () => {
    const [a, b] = [ist("raum", "2026-03-03", 41_000, "Hafen", { vorgang: "teil" }), ist("raum", "2026-04-03", 41_000, "Hafen", { vorgang: "teil" })];
    expect(kurz([a, b], [miete()])).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
  });

  it("beginnt die Vorlage im Planjahr, bleibt bis dahin das Vorjahr stehen", () => {
    expect(kurz(jedenMonat(80_000, "Hafen"), [miete({}, MONATE.slice(6))])).toEqual([
      ["vorjahr", "", null, 480_000],
      ["dauerbeleg", "Büromiete", null, 492_300],
    ]);
  });

  it("endet die Vorlage im Planjahr, kommt danach nichts aus dem Vorjahr zurück", () => {
    const posten = miete().posten.slice(0, 3);
    expect(kurz(jedenMonat(80_000, "Hafen"), [miete({ posten })])).toEqual([["dauerbeleg", "Büromiete", null, 246_150]]);
  });

  it("beendete Quelle: Ihre Beträge des Vorjahres stehen ausgenommen mit Grund daneben", () => {
    const beendet = miete({ posten: [], termine: [], ende: "Dauerbeleg beendet" });
    expect(kurz(jedenMonat(80_000, "Hafen", { quelle: "miete" }), [beendet])).toEqual([["dauerbeleg", "Büromiete", "Dauerbeleg beendet", 960_000]]);
    // Ohne Istbeträge keine leere Zeile
    expect(kurz([], [beendet])).toEqual([]);
  });

  it("ein stornierter und von Hand ersetzter Beleg zählt nicht doppelt", () => {
    const ok = jedenMonat(82_050, "Hafen", { quelle: "miete" });
    const falsch = ist("raum", "2026-12-03", 82_050, "Hafen", { quelle: "miete", vorgang: "falsch" });
    const posten = [...ok.slice(0, 11), falsch, { ...falsch, betrag: -82_050 }, ist("raum", "2026-12-05", 82_050, "Hafen")];
    expect(kurz(posten, [miete()])).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
  });
  it("ohne Storno wird derselbe ersetzte Beleg erkannt (Gegenstück)", () => {
    const ok = jedenMonat(82_050, "Hafen", { quelle: "miete" });
    expect(kurz([...ok.slice(0, 11), ist("raum", "2026-12-05", 82_050, "Hafen")], [miete()])).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
  });
  it("beendete Quelle: ältere Belege desselben Vertrags zählen auch nicht", () => {
    const beendet = miete({ posten: [], ende: "Dauerbeleg beendet" });
    const posten = [...jedenMonat(82_050, "Hafen", {}, MONATE.slice(0, 9)), ...jedenMonat(82_050, "Hafen", { quelle: "miete" }, MONATE.slice(9))];
    expect(kurz(posten, [beendet]).filter((z) => z[2] === null)).toEqual([]);
  });

  it("zwei gleiche Vorlagen desselben Partners ersetzen je eigene Belege", () => {
    const zwei = [...jedenMonat(82_050, "Hafen"), ...jedenMonat(82_050, "Hafen")];
    expect(kurz(zwei, [miete(), miete({ id: "miete2", bezeichnung: "Lager" })])).toEqual([
      ["dauerbeleg", "Büromiete", null, 984_600],
      ["dauerbeleg", "Lager", null, 984_600],
    ]);
  });

  it("beendete Quelle: Was nach dem ersten verknüpften Beleg von Hand kommt, läuft weiter", () => {
    const posten = [...jedenMonat(82_050, "Hafen", { quelle: "miete" }, MONATE.slice(0, 6)), ...jedenMonat(82_050, "Hafen", {}, MONATE.slice(6))];
    expect(kurz(posten, [miete({ posten: [], ende: "Dauerbeleg beendet" })]).filter((z) => z[2] === null)).toEqual([["vorjahr", "", null, 492_300]]);
  });

  it("Verknüpfte Belege aus Monaten vor dem ersten Termin belegen keinen Termin des Vertrags", () => {
    const halb = MONATE.slice(6);
    const posten = [...jedenMonat(82_050, "Hafen", { quelle: "miete" }, MONATE.slice(0, 6)), ...jedenMonat(82_050, "Hafen", {}, halb)];
    expect(kurz(posten, [miete({}, halb)])).toEqual([["dauerbeleg", "Büromiete", null, 492_300]]);
  });

  it("Rumpfjahr: Belege aus Monaten, die es nicht hat, nehmen keinen Termin weg", () => {
    const jahr = { von: "2027-07-01", bis: "2027-12-31" };
    expect(kurz(jedenMonat(82_050, "Hafen"), [miete({}, MONATE.slice(6))], { jahr })).toEqual([["dauerbeleg", "Büromiete", null, 492_300]]);
  });

  it("Was einmalig ist, misst sich auch am Beendeten", () => {
    const posten = [...jedenMonat(82_050, "Hafen", { quelle: "miete" }), ist("raum", "2026-05-04", 200_000, "Umzug")];
    expect(kurz(posten, [miete({ posten: [], ende: "Dauerbeleg beendet" })])).toEqual([
      ["vorjahr", "", null, 200_000],
      ["dauerbeleg", "Büromiete", "Dauerbeleg beendet", 984_600],
    ]);
  });

  it("beendeter Stellplatz, daneben laufende Miete von Hand beim selben Partner: die Miete bleibt ganz", () => {
    const miethand = jedenMonat(82_000, "Hafen");
    const platz = jedenMonat(80_000, "Hafen", { quelle: "miete" }, MONATE.slice(9));
    const zeilen = kurz([...miethand, ...platz], [miete({ posten: [], ende: "Dauerbeleg beendet" })]);
    expect(zeilen.filter((z) => z[2] === null)).toEqual([["vorjahr", "", null, 12 * 82_000]]);
  });

  it("Reihenfolge: beendete und laufende Vorlage desselben Partners in beiden Reihenfolgen gleich", () => {
    const posten = [
      ...jedenMonat(82_050, "Hafen", {}, MONATE.slice(0, 4)),
      ...jedenMonat(82_050, "Hafen", { quelle: "alt" }, MONATE.slice(4, 8)),
      ...jedenMonat(82_050, "Hafen", { quelle: "miete" }, MONATE.slice(8)),
    ];
    const alt = miete({ id: "alt", bezeichnung: "Alt", posten: [], ende: "Dauerbeleg beendet" });
    const zaehlend = (q: PlanQuelle[]) => kurz(posten, q).filter((z) => z[2] === null);
    expect(zaehlend([alt, miete()])).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
    expect(zaehlend([miete(), alt])).toEqual([["dauerbeleg", "Büromiete", null, 984_600]]);
  });

  it("Quelle ohne Planbetrag und ohne Ende: Es bleibt beim Vorjahr", () => {
    expect(kurz(jedenMonat(80_000, "Hafen", { quelle: "miete" }), [miete({ posten: [] })])).toEqual([["vorjahr", "", null, 960_000]]);
  });

  it("Was einmalig ist, misst sich weiter an der ganzen Kostenart, auch am Bekannten", () => {
    const reinigung = ist("raum", "2026-05-03", 5_000, "Reinigung");
    expect(kurz([...jedenMonat(80_000, "Hafen", { quelle: "miete" }), reinigung], [miete()])[0]).toEqual(["vorjahr", "", null, 5_000]);
  });

  it("abweichendes Wirtschaftsjahr: „ab“ zählt nach der Lage im Wirtschaftsjahr", () => {
    const jahr = { von: "2026-07-01", bis: "2027-06-30" };
    const basis = { von: "2025-07-01", bis: "2026-06-30" };
    const belege = ["2025-08-03", "2025-12-03", "2026-01-03", "2026-06-03"].map((datum) => ist("raum", datum, 80_000, "Hafen"));
    const ab = ["2027-01-03", "2027-02-03", "2027-03-03", "2027-04-03", "2027-05-03", "2027-06-03"];
    const quelle = miete({ termine: ab, posten: ab.map((datum) => ({ kostenart: "raum", datum, betrag: 82_050 })) });
    const [rest, vertrag] = planVorbelegung(belege, { ...VORGABEN, jahr, basis }, [quelle]);
    expect(rest!.basis).toEqual([0, 80_000, 0, 0, 0, 80_000, 0, 0, 0, 0, 0, 0]);
    expect(vertrag!.betraege).toEqual([0, 0, 0, 0, 0, 0, ...ab.map(() => 82_050)]);
  });
});

describe("Termine einer Vorlage im Planjahr", () => {
  const JAHR = { von: "2027-01-01", bis: "2027-12-31" };
  const monatlich = { nextDate: "2027-05-31", recurrence: "P1M", anchorDay: 31 } as const;

  it("vor und zurück im selben Rhythmus, am Ankertag, höchstens ab dem ersten bekannten Termin", () => {
    const ganz = vorlagenTermine(monatlich, "2020-01-31", JAHR);
    expect(ganz).toHaveLength(12);
    expect(ganz.slice(0, 5)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    // Der erste Beleg lag an einem anderen Tag desselben Monats
    expect(vorlagenTermine(monatlich, "2027-04-05", JAHR)[0]).toBe("2027-04-30");
    expect(vorlagenTermine(monatlich, "2027-05-31", JAHR)).toHaveLength(8);
  });

  it("Beginn und nächster Termin nach dem Jahr oder lange davor", () => {
    expect(vorlagenTermine({ ...monatlich, nextDate: "2028-03-31" }, "2027-11-30", JAHR)).toEqual(["2027-11-30", "2027-12-31"]);
    expect(vorlagenTermine({ ...monatlich, nextDate: "2028-03-31" }, "2028-03-31", JAHR)).toEqual([]);
    expect(vorlagenTermine({ nextDate: "2025-03-01", recurrence: "P1Y", anchorDay: 1 }, "2025-03-01", JAHR)).toEqual(["2027-03-01"]);
  });

  it("bei Wochen zählt der Tag", () => {
    const zweiwoechig = { nextDate: "2027-12-20", recurrence: "P2W", anchorDay: 20 } as const;
    expect(vorlagenTermine(zweiwoechig, "2027-12-06", JAHR)).toEqual(["2027-12-06", "2027-12-20"]);
  });
});
