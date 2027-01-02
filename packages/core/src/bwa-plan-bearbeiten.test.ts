import { describe, expect, it } from "vitest";
import {
  planDiff,
  planEingabeGleich,
  planHandMonat,
  planMitRegler,
  planNeuVorbelegen,
  planQuellenGeaendert,
  type PlanBearbeitungsStand,
} from "./bwa-plan-bearbeiten.ts";
import { VON_HAND_AUSGENOMMEN } from "./bwa-plan-ansicht.ts";
import type { PlanZeile } from "./bwa-plan-zeilen.ts";

const MONATE = ["2027-01-01", "2027-02-01", "2027-03-01"];
const zeile = (over: Partial<PlanZeile> & Pick<PlanZeile, "kostenart">): PlanZeile => ({
  herkunft: "vorjahr",
  herkunftId: null,
  bezeichnung: "",
  basis: [10_000, 20_000, 30_000],
  betraege: [10_000, 20_000, 30_000],
  ausgenommen: null,
  ...over,
});
const stand = (zeilen: PlanZeile[]): PlanBearbeitungsStand => ({
  basis: { von: "2026-01-01", bis: "2026-12-31" },
  verteilung: "saisonal",
  regler: 500,
  reglerJeKostenart: { raum: 250 },
  zeilen,
});

describe("Monate von Hand (#1611, PR 6)", () => {
  it("setzt nur den geänderten Monat einer Kostenart, auch eine echte 0", () => {
    const automatisch = zeile({ kostenart: "raum" });
    const andere = zeile({ kostenart: "kfz", betraege: [1, 2, 3] });
    const mitNull = planHandMonat([automatisch, andere], "raum", MONATE, 1, 0);
    expect(mitNull).toEqual([
      automatisch,
      andere,
      { kostenart: "raum", herkunft: "hand", herkunftId: null, bezeichnung: "", basis: null, betraege: [null, 0, null], ausgenommen: null },
    ]);
    const mitZweiMonaten = planHandMonat(mitNull, "raum", MONATE, 2, 45_678);
    expect(mitZweiMonaten.at(-1)?.betraege).toEqual([null, 0, 45_678]);
    expect(mitZweiMonaten[0]).toBe(automatisch);
    expect(mitZweiMonaten[1]).toBe(andere);
  });

  it("nimmt über null den Monat zurück zur Vorbelegung und entfernt eine leere Handzeile", () => {
    const hand = zeile({ kostenart: "raum", herkunft: "hand", basis: null, betraege: [0, null, 42] });
    const automatisch = zeile({ kostenart: "raum" });
    const zurueck = planHandMonat([automatisch, hand], "raum", MONATE, 2, null);
    expect(zurueck.at(-1)?.betraege).toEqual([0, null, null]);
    expect(planHandMonat(zurueck, "raum", MONATE, 0, null)).toEqual([automatisch]);
    expect(planHandMonat([automatisch], "raum", MONATE, 0, null)).toEqual([automatisch]);
  });

  it("berücksichtigt die Monate des Rumpfjahrs, ohne Monate außerhalb anzulegen", () => {
    const kurz = ["2027-10-01", "2027-11-01"];
    const ergebnis = planHandMonat([zeile({ kostenart: "raum", basis: [1, 2], betraege: [1, 2] })], "raum", kurz, 1, 99);
    expect(ergebnis.at(-1)?.betraege).toEqual([null, 99]);
    expect(() => planHandMonat([], "raum", kurz, 2, 1)).toThrow(/Monat/);
  });
});

describe("Regler je Kostenart (#1611, PR 6)", () => {
  it("verändert nur geschätzte Werte der gewählten Kostenart, nicht Verträge, Handwerte oder andere Kostenarten", () => {
    const geschaetzt = zeile({ kostenart: "raum" });
    const andere = zeile({ kostenart: "versicherungen", betraege: [100, 100, 100] });
    const vertrag = zeile({ kostenart: "raum", herkunft: "dauerbeleg", herkunftId: "miete", basis: null, betraege: [500, 500, 500] });
    const hand = zeile({ kostenart: "raum", herkunft: "hand", basis: null, betraege: [0, null, null] });
    const ergebnis = planMitRegler(stand([geschaetzt, andere, vertrag, hand]), "raum", 1_000);
    expect(ergebnis.reglerJeKostenart).toEqual({ raum: 1_000 });
    expect(ergebnis.zeilen[0]?.betraege).toEqual([11_000, 22_000, 33_000]);
    expect(ergebnis.zeilen[1]).toBe(andere);
    expect(ergebnis.zeilen[2]).toBe(vertrag);
    expect(ergebnis.zeilen[3]).toBe(hand);
  });

  it("verwendet die vorhandene Verteilungs-semantik: Rest gleichmäßig, Einzelnes saisonal", () => {
    const rest = zeile({ kostenart: "raum" });
    const einzeln = zeile({ kostenart: "raum", herkunftId: "messe", bezeichnung: "Messe", ausgenommen: "Einmalig" });
    const ergebnis = planMitRegler({ ...stand([rest, einzeln]), verteilung: "gleichmaessig" }, "raum", 0);
    // Die Ausgangswerte haben bereits 5 % bzw. 2,5 % im Kopf; 0 % ist eine ausdrückliche Überschreibung.
    expect(ergebnis.zeilen[0]?.betraege).toEqual([20_000, 20_000, 20_000]);
    expect(ergebnis.zeilen[1]?.betraege).toEqual([10_000, 20_000, 30_000]);
  });

  it.each(["neutralAufwand", "neutralErtrag"] as const)("lässt %s auch bei gleichmäßiger Verteilung in den Monaten des Vorjahres", (kostenart) => {
    const uebernommen = zeile({ kostenart, basis: [12_000, 0, 30_000], betraege: [12_000, 0, 30_000] });
    const wiederAusgenommen = { ...uebernommen, ausgenommen: VON_HAND_AUSGENOMMEN };
    const ergebnis = planMitRegler({ ...stand([uebernommen, wiederAusgenommen]), verteilung: "gleichmaessig" }, kostenart, 1_000);
    expect(ergebnis.zeilen.map((z) => z.betraege)).toEqual([
      [13_200, 0, 33_000],
      [13_200, 0, 33_000],
    ]);
  });
});

describe("Neu vorbelegen mit erhaltenen Entscheidungen (#1611, PR 6)", () => {
  it("ersetzt automatische Werte, aber keine Hand-Monate, Ausnahmen oder Einzelentscheidungen", () => {
    const automatisch = zeile({ kostenart: "raum", betraege: [10_000, 10_000, 10_000] });
    const hand = zeile({ kostenart: "raum", herkunft: "hand", basis: null, betraege: [0, null, 77] });
    const ausgenommen = zeile({ kostenart: "kfz", herkunftId: "alt", bezeichnung: "Alt", ausgenommen: "Dauerbeleg beendet" });
    const einzeln = zeile({ kostenart: "werbeReise", herkunftId: "messe", bezeichnung: "Messe", ausgenommen: null, steuersatz: 700 });
    const verwaist = zeile({ kostenart: "personal", betraege: [1, 1, 1] });
    const frisch = [
      zeile({ kostenart: "raum", betraege: [90_000, 90_000, 90_000] }),
      zeile({ kostenart: "kfz", herkunftId: "alt", bezeichnung: "Neu", basis: [2, 2, 2], betraege: [2, 2, 2], ausgenommen: null }),
      zeile({ kostenart: "werbeReise", herkunftId: "messe", bezeichnung: "Messe neu", basis: [3, 3, 3], betraege: [3, 3, 3], ausgenommen: "Neu erkannt" }),
      zeile({ kostenart: "erloese", betraege: [4, 4, 4] }),
    ];
    const ergebnis = planNeuVorbelegen(stand([automatisch, hand, ausgenommen, einzeln, verwaist]), frisch, { von: "2026-02-01", bis: "2027-01-31" });
    expect(ergebnis.basis).toEqual({ von: "2026-02-01", bis: "2027-01-31" });
    expect(ergebnis.regler).toBe(500);
    expect(ergebnis.reglerJeKostenart).toEqual({ raum: 250 });
    expect(ergebnis.zeilen).toEqual([
      frisch[0],
      hand,
      { ...frisch[1], bezeichnung: "Alt", ausgenommen: "Dauerbeleg beendet" },
      { ...frisch[2], bezeichnung: "Messe", ausgenommen: null, steuersatz: 700 },
      frisch[3],
    ]);
    expect(ergebnis.zeilen).not.toContain(verwaist);
  });

  it("hält eine vorhandene Ausnahme auch dann, wenn die neue Vorbelegung sie freigeben würde", () => {
    const alt = zeile({ kostenart: "raum", ausgenommen: "Von Hand ausgenommen" });
    const neu = zeile({ kostenart: "raum", betraege: [8, 8, 8], ausgenommen: null });
    expect(planNeuVorbelegen(stand([alt]), [neu], { von: "2026-01-01", bis: "2026-12-31" }).zeilen).toEqual([
      { ...neu, bezeichnung: alt.bezeichnung, ausgenommen: "Von Hand ausgenommen" },
    ]);
  });

  it("hält Ausnahmen, Einzelentscheidungen und ausdrückliche Steuersätze auch ohne frische Quelle", () => {
    const ausgenommen = zeile({ kostenart: "kfz", herkunftId: "weg", ausgenommen: "Bewusst nicht eingeplant" });
    const einzeln = zeile({ kostenart: "werbeReise", herkunftId: "auch-weg", ausgenommen: null });
    const steuer = zeile({ kostenart: "raum", steuersatz: 1900 });
    const gespeichert = stand([ausgenommen, einzeln, steuer]);
    expect(planNeuVorbelegen(gespeichert, [], gespeichert.basis).zeilen).toEqual([ausgenommen, einzeln, steuer]);
  });
});

describe("Diff und Vergleich (#1611, PR 6)", () => {
  it("unterscheidet 0 von null und nennt neue, geänderte und entfallene Zeilen sowie die Basis", () => {
    const vorher = stand([zeile({ kostenart: "raum", betraege: [0, null, 4] })]);
    const nachher = {
      ...stand([zeile({ kostenart: "raum", betraege: [null, 0, 4] }), zeile({ kostenart: "kfz" })]),
      basis: { von: "2026-02-01", bis: "2027-01-31" },
    };
    const diff = planDiff(vorher, nachher, MONATE);
    expect(diff.basisGeaendert).toBe(true);
    expect(diff.zeilen.map((z) => [z.art, z.schluessel])).toEqual([
      ["geaendert", "raum|vorjahr|"],
      ["neu", "kfz|vorjahr|"],
    ]);
    expect(diff.zeilen[0]?.monate).toEqual([
      { monat: MONATE[0], vorher: 0, nachher: null },
      { monat: MONATE[1], vorher: null, nachher: 0 },
    ]);
    expect(planEingabeGleich(vorher, vorher)).toBe(true);
    expect(planEingabeGleich(vorher, nachher)).toBe(false);
  });

  it("vergleicht unabhängig von der Reihenfolge der Regler-Schlüssel und Zeilen", () => {
    const a: PlanBearbeitungsStand = {
      ...stand([
        zeile({ kostenart: "raum", betraege: [11_000, 22_000, 33_000] }),
        zeile({ kostenart: "kfz", herkunftId: "werkstatt", bezeichnung: "Werkstatt", betraege: [4_000, 5_000, 6_000] }),
      ]),
      reglerJeKostenart: { raum: 250, kfz: 100 },
    };
    const b: PlanBearbeitungsStand = {
      ...a,
      reglerJeKostenart: { kfz: 100, raum: 250 },
      zeilen: [...a.zeilen].reverse(),
    };
    expect(planEingabeGleich(a, b)).toBe(true);
  });

  it("lässt unveränderte Zeilen im Diff weg", () => {
    const gleich = zeile({ kostenart: "raum", betraege: [7_000, 8_000, 9_000] });
    const vorher = stand([gleich, zeile({ kostenart: "kfz", betraege: [1_000, 2_000, 3_000] })]);
    const nachher = stand([{ ...gleich }, zeile({ kostenart: "kfz", betraege: [1_000, 2_000, 9_000] })]);
    const diff = planDiff(vorher, nachher, MONATE);
    expect(diff.basisGeaendert).toBe(false);
    expect(diff.zeilen.map((z) => z.schluessel)).toEqual(["kfz|vorjahr|"]);
    expect(diff.zeilen[0]?.monate).toEqual([{ monat: MONATE[2], vorher: 3_000, nachher: 9_000 }]);
  });
});

describe("Quellenvergleich für das Banner (#1611, PR 6)", () => {
  it("ignoriert Hand-Monate, Regler-Ergebnisse, Steuersätze und bewusste Übernahmeentscheidungen", () => {
    const alt = zeile({ kostenart: "raum", basis: [100, 200, 300], betraege: [110, 220, 330], steuersatz: 1900 });
    const frisch = { ...alt, betraege: [500, 500, 500], steuersatz: null };
    const hand = zeile({ kostenart: "raum", herkunft: "hand", basis: null, betraege: [0, null, null] });
    const ausgenommen = zeile({ kostenart: "kfz", herkunftId: "alt", ausgenommen: VON_HAND_AUSGENOMMEN });
    const frischAusgenommen = { ...ausgenommen, ausgenommen: null };
    const uebernommen = zeile({ kostenart: "werbeReise", herkunftId: "messe", ausgenommen: null });
    const frischUebernommen = { ...uebernommen, ausgenommen: "Neu erkannt" };
    const gespeichert = stand([alt, hand, ausgenommen, uebernommen]);
    expect(planQuellenGeaendert(gespeichert, [frisch, frischAusgenommen, frischUebernommen], gespeichert.basis)).toBe(false);
  });

  it("meldet neue, entfernte und inhaltlich geänderte Quellen sowie einen anderen Basiszeitraum", () => {
    const alt = zeile({ kostenart: "raum", basis: [100, 200, 300], betraege: [110, 220, 330] });
    const gespeichert = stand([alt]);
    expect(planQuellenGeaendert(gespeichert, [], gespeichert.basis)).toBe(true);
    expect(planQuellenGeaendert(stand([]), [alt], gespeichert.basis)).toBe(true);
    expect(planQuellenGeaendert(gespeichert, [{ ...alt, basis: [100, 201, 300] }], gespeichert.basis)).toBe(true);
    expect(planQuellenGeaendert(gespeichert, [{ ...alt, bezeichnung: "Neuer Name" }], gespeichert.basis)).toBe(true);
    expect(planQuellenGeaendert(gespeichert, [alt], { von: "2026-02-01", bis: "2027-01-31" })).toBe(true);
    expect(planQuellenGeaendert(gespeichert, [], null)).toBe(true);
  });

  it("unterscheidet feste Beträge und automatische Ausnahmen von manuellen Entscheidungen", () => {
    const festAlt = zeile({ kostenart: "raum", herkunft: "dauerbeleg", herkunftId: "miete", basis: null, betraege: [100, 100, 100] });
    const festNeu = { ...festAlt, betraege: [101, 100, 100] };
    expect(planQuellenGeaendert(stand([festAlt]), [festNeu], stand([festAlt]).basis)).toBe(true);
    const alt = zeile({ kostenart: "kfz", ausgenommen: null });
    const neu = { ...alt, ausgenommen: "Jetzt einmalig" };
    expect(planQuellenGeaendert(stand([alt]), [neu], stand([alt]).basis)).toBe(true);
  });
});
