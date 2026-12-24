import { describe, expect, it } from "vitest";
import { ergebnisOhneUst, FORM43, FORM43_ZEILEN, form43, form43Anteile, form43KostenartZeile } from "./bwa.ts";
import { FORM01, FORM01_ZEILEN, form01, form01Betrag, form01KostenartZeile } from "./bwa-form01.ts";
import { kostenartOf } from "./bwa-kostenart.ts";
import {
  istPlanbar,
  PLAN_KOSTENARTEN,
  planForm01,
  planForm43,
  planJahreswert,
  planMonate,
  verteilePlan,
  type PlanKostenart,
  type PlanWert,
} from "./bwa-plan.ts";
import { wirtschaftsjahr } from "./wirtschaftsjahr.ts";

/* Plan der BWA (#1611). Alle Beträge sind erfunden. */

const JAHR = { von: "2026-01-01", bis: "2026-12-31" };
const wert = (kostenart: PlanKostenart, monat: string, betrag: number): PlanWert => ({ kostenart, monat, betrag });
const summe = (betraege: readonly number[]) => betraege.reduce((s, b) => s + b, 0);

describe("Monate des Plans", () => {
  it("Kalenderjahr und abweichendes Wirtschaftsjahr", () => {
    expect(planMonate(JAHR)).toHaveLength(12);
    const monate = planMonate(wirtschaftsjahr(2026, { beginnMonat: 10 })!);
    expect([monate.length, monate[0], monate[2], monate[3], monate[11]]).toEqual([12, "2025-10-01", "2025-12-01", "2026-01-01", "2026-09-01"]);
  });

  it("Rumpfjahr ab der Gründung: nur seine Monate, der angefangene zählt ganz", () => {
    expect(planMonate(wirtschaftsjahr(2026, { beginnMonat: 1, gruendung: "2026-10-15" })!)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
  });
});

describe("Jahreswert und Verteilung", () => {
  it("Regler auf die Basis, volle Euro", () => {
    expect(planJahreswert(9_143_250, 500)).toBe(9_600_400);
    expect(planJahreswert(100_050, 0)).toBe(100_100);
    expect(planJahreswert(-100_050, 0)).toBe(-100_100);
    expect(planJahreswert(120_000, -10_000)).toBe(0);
  });

  it("saisonal nach der Basis, die Monate ergeben genau den Jahreswert", () => {
    expect(verteilePlan(60_000, [10_000, 0, 20_000])).toEqual([20_000, 0, 40_000]);
    const monate = verteilePlan(100_000, [1, 1, 1, 1, 1, 1, 1]);
    expect(summe(monate)).toBe(100_000);
    expect(Math.max(...monate) - Math.min(...monate)).toBeLessThan(10);
  });

  it("gleichmäßig ohne Basis und bei einem Monat gegen die Jahressumme", () => {
    expect(verteilePlan(30_000, [0, 0, 0])).toEqual([10_000, 10_000, 10_000]);
    expect(verteilePlan(30_000, [50_000, -20_000, 0])).toEqual([10_000, 10_000, 10_000]);
  });

  it("negative Jahreswerte bleiben saisonal", () => {
    expect(verteilePlan(-30_000, [-10_000, -20_000])).toEqual([-10_000, -20_000]);
  });
});

describe("Plan in den Zeilen der BWA", () => {
  const plan = [
    wert("erloese", "2026-01-01", 800_000),
    wert("erloese", "2026-02-01", 900_000),
    wert("zinsertrag", "2026-02-01", 1_000),
    wert("material", "2026-02-01", 50_000),
    wert("fremdleistungen", "2026-02-01", 100_000),
    wert("versicherungen", "2026-02-01", 20_000),
    wert("betrieblicheSteuern", "2026-02-01", 5_000),
    wert("zinsaufwand", "2026-02-01", 7_000),
    wert("ertragsteuern", "2026-02-01", 30_000),
  ];
  const februar = { von: "2026-02-01", bis: "2026-02-28" };

  it("Form 43: Kostenarten zusammengefasst, nur der Zeitraum", () => {
    const w = planForm43(plan, februar);
    expect(w).toMatchObject({ erloese: 900_000, sonstigeErloese: 1_000, material: 50_000, fremdleistungen: 100_000, sonstigeAufwendungen: 7_000 });
    expect(w.steuernVersicherungenBeitraege).toBe(55_000);
    expect(w.summeKosten).toBe(205_000);
    expect(ergebnisOhneUst(w)).toBe(689_000);
    expect(planForm43(plan, JAHR).erloese).toBe(1_700_000);
    expect(planForm43(plan, { von: "2026-01-01", bis: "2026-01-31" }).erloese).toBe(800_000);
  });

  it("Form 01: derselbe Plan, eigene Zeilen, dasselbe Ergebnis", () => {
    const w = planForm01(plan, februar);
    expect(w).toMatchObject({ umsatzerloese: 900_000, material: 150_000, versicherungen: 20_000, betrieblicheSteuern: 5_000, zinsertrag: 1_000 });
    expect(w).toMatchObject({ rohertrag: 750_000, gesamtkosten: 25_000, betriebsergebnis: 725_000, vorlaeufigesErgebnis: 689_000 });
  });

  it("jede Kostenart landet in einer planbaren Zeile und ändert das Ergebnis beider Formen gleich", () => {
    for (const kostenart of PLAN_KOSTENARTEN) {
      const eins = [wert(kostenart, "2026-02-01", 100)];
      const w43 = planForm43(eins, JAHR);
      const w01 = planForm01(eins, JAHR);
      const belegt = (w: object, form: "form43" | "form01") => {
        const zeilen = (form === "form43" ? FORM43 : FORM01).filter((d) => d.art === "zeile" && (w as Record<string, number>)[d.key] !== 0);
        return zeilen.map((d) => istPlanbar(form, d.key));
      };
      expect(belegt(w43, "form43"), kostenart).toEqual([true]);
      expect(belegt(w01, "form01"), kostenart).toEqual([true]);
      expect(ergebnisOhneUst(w43), kostenart).toBe(w01.vorlaeufigesErgebnis);
    }
  });

  it.each([
    ["SKR03", "4990", "2890"],
    ["SKR04", "6970", "6980"],
  ] as const)("%s: kalkulatorische Kosten und ihre Verrechnung heben sich im Plan auf wie im Ist", (kontenrahmen, kosten, verrechnet) => {
    const salden = [
      { kontenrahmen, account: kosten, saldo: 120_000 },
      { kontenrahmen, account: verrechnet, saldo: -120_000 },
    ];
    const plan = salden.flatMap(({ account, saldo }) => {
      const kostenart = PLAN_KOSTENARTEN.find((k) => k === kostenartOf(kontenrahmen, account));
      return kostenart ? [wert(kostenart, "2026-02-01", form01Betrag(form01KostenartZeile(kostenart), saldo))] : [];
    });
    expect(form01(salden).vorlaeufigesErgebnis).toBe(0);
    expect(planForm01(plan, februar).vorlaeufigesErgebnis).toBe(0);
    expect(ergebnisOhneUst(planForm43(plan, februar))).toBe(0);
  });

  it("im Rumpfjahr zählt der Monat der Gründung", () => {
    expect(planForm01([wert("erloese", "2026-10-01", 500)], { von: "2026-10-15", bis: "2026-12-31" }).umsatzerloese).toBe(500);
  });

  it("Umsatzsteuer und Überleitung sind nicht geplant", () => {
    const nicht = FORM43.filter((d) => !istPlanbar("form43", d.key)).map((d) => d.key);
    const steuer = ["vorsteuer", "ustZahlung", "summeAusgaben", "ergebnis", "nichtAbziehbar", "gewinnEuer"];
    expect(nicht).toEqual(["umsatzsteuer", "ustErstattung", "summeEinnahmen", "buchwertAnlagenabgang", ...steuer]);
    expect(istPlanbar("form01", "bestandsveraenderungen")).toBe(false);
  });

  it("planbar ist genau, was eine Kostenart des Plans erreicht", () => {
    const zeilen43 = new Set(PLAN_KOSTENARTEN.map(form43KostenartZeile));
    const zeilen01 = new Set(PLAN_KOSTENARTEN.map(form01KostenartZeile));
    expect(FORM43_ZEILEN.filter((z) => istPlanbar("form43", z))).toEqual(FORM43_ZEILEN.filter((z) => zeilen43.has(z)));
    expect(FORM01_ZEILEN.filter((z) => istPlanbar("form01", z))).toEqual(FORM01_ZEILEN.filter((z) => zeilen01.has(z)));
  });

  it("das Ergebnis mit Umsatzsteuer ist nicht geplant, sonst wäre die Umsatzsteuer eine Abweichung vom Plan", () => {
    // Ist genau wie geplant: 1.000 € Erlöse netto, dazu 190 € vereinnahmte Umsatzsteuer
    const quelle = { buchungId: "b", sourceType: "invoice", sourceId: "s", rechnungId: null, belegId: null, konto: null, buchungsdatum: "2026-02-10" };
    const zeilen = { einnahmenSteuerpflichtig: 100_000, vereinnahmteUst: 19_000 };
    const posten = { datum: "2026-02-10", kontenrahmen: "SKR03" as const, zeilen, quelle };
    const ist = form43(form43Anteile({ ...posten, bewirtungNichtAbziehbar: 0, geschenkeNichtAbziehbar: 0, gewerbesteuerNichtAbziehbar: 0 }), februar);
    const soll = planForm43([wert("erloese", "2026-02-01", 100_000)], februar);
    const abweichend = FORM43.filter((d) => istPlanbar("form43", d.key) && ist[d.key] !== soll[d.key]).map((d) => d.key);
    expect(abweichend).toEqual([]);
    expect(ergebnisOhneUst(ist)).toBe(ergebnisOhneUst(soll));
  });

  it("Ergebnis ohne Umsatzsteuer lässt im Ist Umsatz- und Vorsteuer weg", () => {
    const quelle = { buchungId: "b", sourceType: "invoice", sourceId: "s", rechnungId: null, belegId: null, konto: null, buchungsdatum: "2026-02-10" };
    const anteile = form43Anteile({
      datum: "2026-02-10",
      kontenrahmen: "SKR03",
      zeilen: { einnahmenSteuerpflichtig: 100_000, vereinnahmteUst: 19_000, "ausgabe:edv": 10_000, vorsteuer: 1_900, restbuchwert: 3_000, schuldzinsen: 500 },
      bewirtungNichtAbziehbar: 0,
      geschenkeNichtAbziehbar: 0,
      gewerbesteuerNichtAbziehbar: 0,
      quelle,
    });
    expect(ergebnisOhneUst(form43(anteile, februar))).toBe(86_500);
  });
});
