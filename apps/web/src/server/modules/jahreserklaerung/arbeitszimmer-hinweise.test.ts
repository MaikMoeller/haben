import { describe, expect, it } from "vitest";
import { arbeitszimmerIssues } from "./arbeitszimmer-hinweise.ts";
import type { EuerYear } from "./typen.ts";

/* Hinweise zum Arbeitszimmer in der Anlage EÜR (#2391, #2944), ohne Datenbank: Die gebuchten Beträge stehen als Literal da. */

type Stand = Pick<EuerYear, "year" | "figures" | "jahrespauschale" | "tagespauschaleAusschluss">;
const hinweise = (stand: Partial<Stand>) =>
  arbeitszimmerIssues({ year: 2025, figures: {}, jahrespauschale: 0, tagespauschaleAusschluss: { betrag: 0, monate: [] }, ...stand });

describe("Arbeitszimmer neben der Tagespauschale (§ 4 Abs. 5 Satz 1 Nr. 6c Satz 3 EStG, #2391)", () => {
  it("erklärt Belege neben der Tagespauschale, ohne einen Zeitraum zu behaupten", () => {
    const [belege, ...weitere] = hinweise({ figures: { arbeitszimmer: 60_000, tagespauschale: 126_000 } });
    expect(weitere).toEqual([]);
    expect(belege).toMatchObject({ tone: "hinweis", link: "/pauschalen" });
    for (const text of ["600,00", "1.260,00", "Nr. 6c Satz 3", "aus Belegen", "lässt sich aus ihnen nicht ablesen"]) expect(belege?.text).toContain(text);
  });

  it("nennt beide Pauschalen in verschiedenen Monaten", () => {
    const [pauschale] = hinweise({ jahrespauschale: 63_000, figures: { arbeitszimmer: 63_000, tagespauschale: 72_000 } });
    expect(pauschale?.text).toContain("in verschiedenen Monaten");
    expect(pauschale?.text).toContain("jede der beiden Pauschalen");
  });

  it("nennt bei Überschneidung die Monate und den Betrag", () => {
    const [treffer] = hinweise({
      jahrespauschale: 126_000,
      tagespauschaleAusschluss: { betrag: 7_200, monate: [9] },
      figures: { arbeitszimmer: 126_000, tagespauschale: 72_000 },
    });
    expect(treffer?.text).toContain("Betroffen sind September");
    expect(treffer?.text).toContain("72,00");
  });

  it("erklärt die Kürzung auch, wenn die Jahrespauschale in einem anderen Betrieb steht (#2944)", () => {
    const [treffer, ...weitere] = hinweise({ tagespauschaleAusschluss: { betrag: 7_200, monate: [9] }, figures: { tagespauschale: 7_200 } });
    expect(weitere).toEqual([]);
    expect(treffer?.text).toContain("in einem anderen Betrieb");
    expect(treffer?.text).toContain("Betroffen sind September");
    expect(treffer?.text).not.toContain(" 0,00");
  });

  it("schweigt, wenn nur eines gebucht ist", () => {
    expect(hinweise({ figures: { arbeitszimmer: 60_000 } })).toEqual([]);
    expect(hinweise({ figures: { tagespauschale: 126_000 } })).toEqual([]);
    expect(hinweise({ jahrespauschale: 126_000, figures: { arbeitszimmer: 126_000 } })).toEqual([]);
  });
});

describe("Belege neben der Jahrespauschale (§ 4 Abs. 5 Satz 1 Nr. 6b Satz 3 EStG, #2944)", () => {
  // Zeile der Anlage EÜR: 63 (2023), 65 (2024, 2025), 66 (2026)
  it.each([
    [2023, 63],
    [2024, 65],
    [2025, 65],
    [2026, 66],
  ])("%i: nennt Betrag und Zeile %i als Hinweis, nicht als Sperre", (year, zeile) => {
    const issues = hinweise({ year, jahrespauschale: 126_000, figures: { arbeitszimmer: 126_000, arbeitszimmerNichtAbziehbar: 30_000 } });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ tone: "hinweis", link: "/pauschalen" });
    expect(issues[0]?.text).toContain("300,00");
    expect(issues[0]?.text).toContain("1.260,00");
    expect(issues[0]?.text).toContain(`als nicht abziehbar in Zeile ${zeile} (E6005102)`);
  });

  it("nennt eine Erstattung als solche, nicht als negativen Betrag", () => {
    const [erstattung] = hinweise({ jahrespauschale: 126_000, figures: { arbeitszimmer: 126_000, arbeitszimmerNichtAbziehbar: -12_605 } });
    expect(erstattung?.text).toContain("Die Erstattung zum Arbeitszimmer von 126,05\u00a0€ steht");
    // Ob eine Erstattung für früher abgezogene Kosten den Gewinn erhöht, regeln Gesetz, Anleitung und BMF-Schreiben nicht
    expect(erstattung?.text).toContain("in einem früheren Jahr abgezogen, kann sie den Gewinn erhöhen");
    expect(erstattung?.text).toContain("Steuerberatung");
    const [beleg] = hinweise({ jahrespauschale: 126_000, figures: { arbeitszimmer: 126_000, arbeitszimmerNichtAbziehbar: 12_605 } });
    expect(beleg?.text).not.toContain("Steuerberatung");
  });

  it("nennt die Jahrespauschale eines anderen Betriebs ohne deren Betrag", () => {
    const [anderer] = hinweise({ figures: { arbeitszimmerNichtAbziehbar: 30_000 } });
    expect(anderer?.text).toContain("aus einem anderen Betrieb; sie gilt für alle deine Betriebe");
    expect(anderer?.text).toContain("hebe die Jahrespauschale dort auf");
    expect(anderer?.text).not.toContain(" 0,00");
  });
});
