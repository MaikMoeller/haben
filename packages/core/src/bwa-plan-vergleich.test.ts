import { describe, expect, it } from "vitest";
import { sichtbareZeilen } from "./bwa-ansicht.ts";
import { bwaErklaerung } from "./bwa-export.ts";
import { FORM43 } from "./bwa.ts";
import { FORM01 } from "./bwa-form01.ts";
import type { PlanQuelle } from "./bwa-plan-bekannt.ts";
import { type PlanKostenart, planMonate } from "./bwa-plan.ts";
import {
  bwaZeilenMitPlan,
  bwaZeilenwert,
  planHerkunft,
  planHindernis,
  planHinweise,
  planRichtung,
  planSpalten,
  type PlanVergleichsbasis,
} from "./bwa-plan-vergleich.ts";
import { planWerte, type PlanHerkunft, type PlanZeile } from "./bwa-plan-zeilen.ts";
import { planVorbelegung, type PlanIst } from "./bwa-plan-vorbelegung.ts";
import type { Zeitraum } from "./bwa-zeitraum.ts";

/* Vergleich der BWA mit dem Plan (#1611). Alle Beträge sind erfunden. */

const JAHR = { von: "2026-01-01", bis: "2026-12-31" };
const MAERZ = { von: "2026-03-01", bis: "2026-03-31" };
const KALENDERJAHR = { beginnMonat: 1 };

const zeile = (kostenart: PlanKostenart, herkunft: PlanHerkunft, betraege: PlanZeile["betraege"], rest: Partial<PlanZeile> = {}): PlanZeile => ({
  ...{ kostenart, herkunft, herkunftId: null, bezeichnung: "", basis: null, betraege, ausgenommen: null },
  ...rest,
});
const jeMonat = (betrag: number, monate = 12) => Array<number>(monate).fill(betrag);
const plan = (zeilen: PlanZeile[], zeitraum: Zeitraum = JAHR, rest: Partial<PlanVergleichsbasis> = {}): PlanVergleichsbasis => ({
  ...{ zeitraum, monate: planMonate(zeitraum), zeilen, werte: planWerte(zeilen, planMonate(zeitraum)) },
  ...{ basis: { von: "2025-01-01", bis: "2025-12-31" }, regler: 0, reglerJeKostenart: {}, zeitraumGeaendert: false },
  ...rest,
});

describe("Wann es keinen Vergleich mit dem Plan gibt", () => {
  const mitPlan = plan([zeile("raum", "vorjahr", jeMonat(100))]);

  it("ganze Monate eines Wirtschaftsjahres mit Plan: kein Hindernis", () => {
    for (const z of [MAERZ, JAHR, { von: "2026-02-01", bis: "2026-05-31" }]) expect(planHindernis(z, KALENDERJAHR, mitPlan)).toBeNull();
  });

  it("nennt das Wirtschaftsjahr, für das der Plan fehlt", () => {
    expect(planHindernis(MAERZ, KALENDERJAHR, null)).toMatch(/Für 2026 gibt es noch keinen Plan/);
    expect(planHindernis({ von: "2026-10-01", bis: "2026-10-31" }, { beginnMonat: 10 }, null)).toMatch(/Für 2026\/27 gibt es noch keinen Plan/);
  });

  it.each([
    { von: "2026-03-02", bis: "2026-03-31" },
    { von: "2026-03-01", bis: "2026-04-15" },
  ])("angebrochener Monat %o", (z) => {
    expect(planHindernis(z, KALENDERJAHR, mitPlan)).toMatch(/ganze Monate/);
  });

  it("über mehrere Wirtschaftsjahre, auch wenn es für das letzte einen Plan gibt", () => {
    expect(planHindernis({ von: "2025-12-01", bis: "2026-01-31" }, KALENDERJAHR, mitPlan)).toMatch(/mehrere Wirtschaftsjahre/);
    expect(planHindernis({ von: "2026-09-01", bis: "2026-10-31" }, { beginnMonat: 10 }, mitPlan)).toMatch(/mehrere Wirtschaftsjahre/);
  });

  it("Rumpfjahr: ab dem Gründungstag ist der erste Monat ganz, davor gibt es keinen Plan statt Nullen", () => {
    const rumpf = plan([zeile("raum", "vorjahr", jeMonat(100, 3))], { von: "2026-10-15", bis: "2026-12-31" });
    expect(planHindernis({ von: "2026-10-15", bis: "2026-10-31" }, KALENDERJAHR, rumpf)).toBeNull();
    expect(planHindernis({ von: "2026-10-01", bis: "2026-12-31" }, KALENDERJAHR, rumpf)).toBeNull();
    expect(planHindernis({ von: "2026-10-20", bis: "2026-10-31" }, KALENDERJAHR, rumpf)).toMatch(/ganze Monate/);
    expect(planHindernis(MAERZ, KALENDERJAHR, rumpf)).toMatch(/nur 15\.10\.2026–31\.12\.2026/);
  });
});

describe("Richtung", () => {
  it.each([
    ["form43", "erloese", 900, 1_000, "Unter Plan", "schlechter"],
    ["form43", "summeErloese", 1_100, 1_000, "Über Plan", "besser"],
    ["form43", "werbeReise", 2_100, 1_500, "Über Plan", "schlechter"],
    ["form43", "summeKosten", 900, 1_000, "Unter Plan", "besser"],
    ["form43", "ergebnisOhneUst", -100, 200, "Unter Plan", "schlechter"],
    ["form01", "rohertrag", 1_100, 1_000, "Über Plan", "besser"],
    ["form01", "kalkulatorisch", 1_100, 1_000, "Über Plan", "besser"],
    ["form01", "neutralerAufwand", 1_100, 1_000, "Über Plan", "schlechter"],
    ["form01", "ertragsteuern", 900, 1_000, "Unter Plan", "besser"],
    ["form01", "vorlaeufigesErgebnis", -100, -200, "Über Plan", "besser"],
    ["form43", "raum", 500, 500, "Im Plan", null],
  ] as const)("%s %s: Ist %i, Plan %i → %s, %s", (form, key, ist, soll, text, bewertung) => {
    expect(planRichtung(form, key, ist, soll)).toEqual({ text, bewertung });
  });

  it("ohne Ist und ohne Plan keine Richtung", () => {
    expect(planRichtung("form43", "raum", 0, 0)).toBeNull();
  });

  it("jede planbare Zeile zählt richtig herum: Mehr Erlöse oder weniger Kosten heben das Ergebnis", () => {
    for (const form of ["form43", "form01"] as const) {
      const ergebnis = form === "form43" ? "ergebnisOhneUst" : "vorlaeufigesErgebnis";
      for (const kostenart of ["erloese", "material", "eigenleistungen", "zinsertrag", "neutralAufwand", "ertragsteuern", "kalkulatorisch"] as const) {
        const { zeitraum } = planSpalten(form, plan([zeile(kostenart, "vorjahr", jeMonat(100))]), MAERZ, KALENDERJAHR);
        const [belegt] = (form === "form43" ? FORM43 : FORM01).filter((d) => d.art === "zeile" && bwaZeilenwert(zeitraum, d.key) !== 0);
        const mehr = bwaZeilenwert(zeitraum, belegt!.key) * bwaZeilenwert(zeitraum, ergebnis) > 0;
        expect(planRichtung(form, belegt!.key, 2, 1)?.bewertung, `${form} ${kostenart}`).toBe(mehr ? "besser" : "schlechter");
      }
    }
  });
});

describe("Zeilen mit Plan", () => {
  it("nur Form 43 bekommt das Ergebnis ohne Umsatzsteuer dazu, vor dem Ergebnis mit Umsatzsteuer", () => {
    const keys = bwaZeilenMitPlan("form43").map((d) => d.key);
    expect(keys).toHaveLength(FORM43.length + 1);
    expect(keys.indexOf("ergebnisOhneUst")).toBe(keys.indexOf("ergebnis") - 1);
    expect(bwaZeilenMitPlan("form01")).toEqual(FORM01);
  });

  it("Plan im Zeitraum, kumuliert und im ganzen Jahr, auch bei abweichendem Wirtschaftsjahr", () => {
    const wj = { von: "2025-10-01", bis: "2026-09-30" };
    const p = plan([zeile("erloese", "vorjahr", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], wj);
    const s = planSpalten("form01", p, { von: "2025-12-01", bis: "2025-12-31" }, { beginnMonat: 10 });
    expect([s.zeitraum, s.kumuliert, s.jahr].map((w) => bwaZeilenwert(w, "umsatzerloese"))).toEqual([3, 6, 78]);
  });

  it("eine Zeile, die erst später im Jahr geplant ist, bleibt sichtbar", () => {
    const leer = { art: "zeile" as const, betrag: 0, kumuliert: 0, vergleich: 0, vergleichKumuliert: 0 };
    const zeilen = [
      { ...leer, plan: { richtung: null, offen: 500 } },
      { ...leer, plan: { richtung: null, offen: 0 } },
      { ...leer, vergleich: null, vergleichKumuliert: null, plan: { richtung: null, offen: null } },
    ];
    expect(sichtbareZeilen(zeilen, false)).toEqual([zeilen[0]]);
  });
});

describe("Hinweise zum Vergleich", () => {
  const p = plan([]);
  const ist = (key: string, betrag: number, kumuliert = betrag) => ({ key, label: `Zeile ${key}`, art: "zeile" as const, betrag, kumuliert });

  it("Form 01: nicht geplante Zeilen, die im Ist in den Summen stecken, nur wenn es sie gibt", () => {
    expect(planHinweise("form01", [ist("bestandsveraenderungen", 0), ist("unbesetzt", 0), ist("raum", 5)], p)).toEqual([]);
    const [hinweis] = planHinweise("form01", [ist("bestandsveraenderungen", 0, 700), ist("raum", 5)], p);
    expect(hinweis).toMatch(/^Nicht geplant: Zeile bestandsveraenderungen\. .*im Ist.*nicht im Plan/);
  });

  it("Form 43: Umsatz- und Vorsteuer stecken nicht im verglichenen Ergebnis", () => {
    expect(planHinweise("form43", [ist("umsatzsteuer", 190), ist("vorsteuer", 19)], p)).toEqual([]);
  });

  it("nach einer Umstellung des Wirtschaftsjahres deckt der Plan das Jahr nur teilweise", () => {
    const [hinweis] = planHinweise("form43", [], { ...p, zeitraumGeaendert: true });
    expect(hinweis).toMatch(/Wirtschaftsjahr.*geändert.*nur für 2026/);
  });
});

describe("Herkunft der Planzahl", () => {
  const MIETE = "38760000-0000-4000-8000-000000000001";

  it("je Zeile der Form die Bestandteile im Zeitraum, die größten zuerst; zusammen der Planbetrag", () => {
    const p = plan(
      [
        zeile("versicherungen", "vorjahr", jeMonat(1_000)),
        zeile("betrieblicheSteuern", "dauerbeleg", jeMonat(3_000), { herkunftId: MIETE, bezeichnung: "Kfz-Steuer" }),
        zeile("versicherungen", "vorjahr", jeMonat(9_000), { ausgenommen: "Erstattung", bezeichnung: "Einmalig" }),
      ],
      JAHR,
      { regler: 500, reglerJeKostenart: { raum: 100 } },
    );
    const quartal = { von: "2026-01-01", bis: "2026-03-31" };
    const herkunft = planHerkunft("form43", p, quartal);
    expect(herkunft).toEqual({
      steuernVersicherungenBeitraege: [
        { herkunft: "Dauerbelege", bezeichnung: "Kfz-Steuer", betrag: 9_000 },
        { herkunft: "Bisherige Buchungen 2025, +5,0\u00a0%", bezeichnung: "", betrag: 3_000 },
      ],
    });
    expect(bwaZeilenwert(planSpalten("form43", p, quartal, KALENDERJAHR).zeitraum, "steuernVersicherungenBeitraege")).toBe(12_000);
    expect(Object.keys(planHerkunft("form01", p, quartal))).toEqual(["versicherungen", "betrieblicheSteuern"]);
  });

  it("der Regler der Kostenart geht vor; ohne Veränderung steht kein Prozentsatz", () => {
    const text = (reglerJeKostenart: PlanVergleichsbasis["reglerJeKostenart"]) =>
      planHerkunft("form43", plan([zeile("raum", "vorjahr", jeMonat(100))], JAHR, { regler: 500, reglerJeKostenart }), MAERZ).raum![0]!.herkunft;
    expect(text({ raum: -1_000 })).toBe("Bisherige Buchungen 2025, -10,0\u00a0%");
    expect(text({ raum: 0 })).toBe("Bisherige Buchungen 2025");
  });

  it("ein übernommener beendeter Dauerbeleg nennt Basiszeitraum und Regler seiner Schätzung", () => {
    const quelle: PlanQuelle = {
      herkunft: "dauerbeleg",
      id: MIETE,
      bezeichnung: "Wartungsvertrag",
      posten: [],
      ende: "Dauerbeleg beendet",
      partner: "rechenzentrum",
      termine: [],
    };
    const ist: PlanIst = {
      kostenart: "instandhaltung",
      datum: "2025-03-15",
      betrag: 10_000,
      partner: { schluessel: "rechenzentrum", id: MIETE, name: "Rechenzentrum" },
      quelle: MIETE,
    };
    const [beendet] = planVorbelegung(
      [ist],
      { basis: { von: "2025-01-01", bis: "2025-12-31" }, jahr: JAHR, verteilung: "saisonal", regler: 500, reglerJeKostenart: {} },
      [quelle],
    );
    expect(beendet).toMatchObject({ herkunft: "dauerbeleg", ausgenommen: "Dauerbeleg beendet" });
    expect(beendet!.basis).not.toBeNull();

    const [teil] = planHerkunft("form43", plan([{ ...beendet!, ausgenommen: null }], JAHR, { regler: 500 }), MAERZ).instandhaltung!;
    expect(teil).toMatchObject({ bezeichnung: "Wartungsvertrag", betrag: 10_500 });
    expect(teil!.herkunft).toContain("2025");
    expect(teil!.herkunft).toContain("+5,0\u00a0%");
  });

  it("von Hand ersetzt die Vorbelegung nur in seinen Monaten", () => {
    const hand = zeile("raum", "hand", [null, null, 700, ...Array<null>(9).fill(null)]);
    const p = plan([zeile("raum", "vorjahr", jeMonat(100)), hand]);
    expect(planHerkunft("form43", p, { von: "2026-02-01", bis: "2026-03-31" }).raum).toEqual([
      { herkunft: "Von Hand", bezeichnung: "", betrag: 700 },
      { herkunft: "Bisherige Buchungen 2025", bezeichnung: "", betrag: 100 },
    ]);
  });

  it("manuelle 0 und eine auf 0 ausgeglichene Planzeile bleiben als Herkunft sichtbar", () => {
    const p = plan([
      zeile("raum", "hand", jeMonat(0), { bezeichnung: "Nullplan" }),
      zeile("instandhaltung", "vorjahr", [100, -100, 0, ...Array<number>(9).fill(0)]),
    ]);
    expect(planHerkunft("form43", p, { von: "2026-01-01", bis: "2026-03-31" })).toEqual({
      raum: [{ herkunft: "Von Hand", bezeichnung: "Nullplan", betrag: 0 }],
      instandhaltung: [{ herkunft: "Bisherige Buchungen 2025", bezeichnung: "", betrag: 0 }],
    });
  });

  it("verrechnete kalkulatorische Kosten mindern in Form 43 ihre Zeile", () => {
    const p = plan([zeile("kalkulatorisch", "hand", jeMonat(100))]);
    expect(planHerkunft("form43", p, MAERZ).verschiedeneKosten![0]!.betrag).toBe(-100);
    expect(planHerkunft("form01", p, MAERZ).kalkulatorisch![0]!.betrag).toBe(100);
  });
});

describe("bwaErklaerung mit Plan", () => {
  it("sagt ohne Farbe, wann über Plan besser ist, in der Form 01 auch für die verrechneten kalkulatorischen Kosten", () => {
    const nachteil = "besser, bei Kosten, Aufwand und Steuern schlechter; unter Plan ist es umgekehrt.";
    expect(bwaErklaerung("form43", true)).toContain(`Über Plan ist bei Erlösen, Erträgen und Ergebnissen ${nachteil}`);
    expect(bwaErklaerung("form43", true)).not.toContain("kalkulatorische");
    expect(bwaErklaerung("form01", true)).toContain(
      `Über Plan ist bei Erlösen, Erträgen, Leistungen und Ergebnissen ${nachteil} Verrechnete kalkulatorische Kosten zählen dabei wie Erträge.`,
    );
    for (const form of ["form43", "form01"] as const) expect(bwaErklaerung(form, false)).not.toContain("Über Plan");
  });

  it("nennt Leistungen in Form 43 nicht als besser: Dort heißt nur die Kostenzeile „Fremdleistungen“ so", () => {
    expect(planRichtung("form43", "fremdleistungen", 200, 100)?.bewertung).toBe("schlechter");
    expect(bwaErklaerung("form43", true)).not.toContain("Leistungen");
  });
});
