import { describe, expect, it } from "vitest";
import { taxIncluded } from "./money.ts";
import { flaechenTeile } from "./privatanteil-flaeche.ts";
import {
  dauerbelegFaellig,
  dauerbelegPeriode,
  dauerbelegPositionen,
  dauerbelegProbleme,
  dauerbelegSummen,
  dauerbelegText,
  EINFUHR_NICHT_AUFTEILEN,
  faelligeTermine,
  folgeTermin,
  KLEINBETRAG_AUFTEILUNG,
  KLEINBETRAG_HINWEIS,
  terminAbStichtag,
  VORSTEUER_HINWEIS,
  vorschauTermine,
} from "./dauerbeleg.ts";

const monatlich = (nextDate: string, anchorDay = Number(nextDate.slice(8, 10)), endDate: string | null = null) => ({
  nextDate,
  recurrence: "P1M" as const,
  anchorDay,
  endDate,
});

describe("Dauerbelege: Positionen (#1975)", () => {
  it("Zeilen mit eigener Kategorie sind die Positionen, die der Beleg bekommt", () => {
    expect(
      dauerbelegPositionen({
        amounts: [
          { taxRate: 1900, net: 4_000, tax: 760, category: "telefon", description: "Telefon" },
          { taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme", description: "25 % privat" },
        ],
      }),
    ).toEqual([
      { category: "telefon", description: "Telefon", taxRate: 1900, net: 4_000, tax: 760 },
      { category: "privatentnahme", description: "25 % privat", taxRate: 1900, net: 1_000, tax: 190 },
    ]);
  });

  it("ohne Betrag: ein Satz ohne Betrag und eine leere Entnahme fallen weg, die Zeile, auf die eine Entnahme verweist, bleibt", () => {
    expect(
      dauerbelegPositionen({
        amounts: [
          { taxRate: 1900, net: 0, tax: 0, category: "telefon", key: "k1" },
          { taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme", key: "k2", parentKey: "k1" },
          { taxRate: 700, net: 0, tax: 0, category: "telefon" },
          { taxRate: 0, net: 500, tax: 0, category: "telefon" },
          { taxRate: 0, net: 0, tax: 0, category: "privatentnahme" },
        ],
      }).map((p) => [p.category, p.taxRate, p.net, p.tax, p.parentId]),
    ).toEqual([
      ["telefon", 1900, 0, 0, undefined],
      ["privatentnahme", 1900, 1_000, 190, 1],
      ["telefon", 0, 500, 0, undefined],
    ]);
  });

  it("eine Zeile ohne Betrag ohne Verweis fällt weg, auch neben einer Zeile mit Betrag desselben Satzes (wie bisher der Lauf)", () => {
    // Sonst bekäme der Beleg eine Position ohne Betrag und ließe sich nicht buchen („Jede Zeile der Aufteilung braucht einen Nettobetrag“)
    const positionen = (amounts: Parameters<typeof dauerbelegPositionen>[0]["amounts"]) =>
      dauerbelegPositionen({ amounts }).map((p) => [p.category, p.net, p.tax]);
    expect(
      positionen([
        { taxRate: 1900, net: 10_000, tax: 1_900, category: "telefon", description: "Telefon" },
        { taxRate: 1900, net: 0, tax: 0, category: "internet", description: "Internet" },
      ]),
    ).toEqual([["telefon", 10_000, 1_900]]);
    expect(
      positionen([
        { taxRate: 1900, net: 0, tax: 0, category: "telefon" },
        { taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme" },
      ]),
    ).toEqual([["privatentnahme", 1_000, 190]]);
  });

  it("eine Entnahmezeile braucht eine betriebliche Position, eine unbekannte Kategorie wird abgewiesen", () => {
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: true, kleinbetrag: false };
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme" }] })).toContain(
      "Eine Entnahmezeile braucht mindestens eine betriebliche Position.",
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: 1_000, tax: 190, category: "anlage" }] })).toContain(
      "Anlagegüter werden nicht als Dauerbeleg erfasst, sondern einzeln mit Abschreibung.",
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: 1_000, tax: 190, category: "geschenkeNichtAbziehbar" }] })).toContain(
      "Eine Position der Vorlage hat eine Kategorie, die es als Dauerbeleg nicht gibt.",
    );
  });

  it("Kleinbetragsrechnung: aufgeteilt wird der Endbetrag je Satz, die Entnahme teilt den Satz mit ihrer Zeile (§ 35 Abs. 1 UStDV)", () => {
    // 39,99 € zu 19 %, 20 % privat: 26,89 € + 5,10 € und 6,72 € + 1,28 €; je Zeile aufgeteilt wären es 5,11 € und 1,27 €
    const amounts = [
      { category: "telefon" as const, taxRate: 1900 as const, net: 2689, tax: 510 },
      { category: "privatentnahme" as const, taxRate: 1900 as const, net: 672, tax: 128 },
    ];
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    expect(dauerbelegProbleme({ ...vorlage, amounts })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: 3_362, tax: 637, category: "telefon" }] })).toEqual([KLEINBETRAG_AUFTEILUNG]);
  });

  it("Kleinbetragsrechnung: je Zeile aufgeteilt geht auch, wie vor der Umstellung (Formular nach einer Änderung, Zeilen mit eigener Kategorie)", () => {
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    const zeile = (net: number, tax: number, category: "telefon" | "privatentnahme") => ({ taxRate: 1900 as const, net, tax, category });
    // 31,99 € und 8,00 € je für sich: 5,11 € + 1,28 € = 6,39 €, der Satz zusammen (39,99 €) ergäbe 6,38 €
    expect(dauerbelegProbleme({ ...vorlage, amounts: [zeile(2_688, 511, "telefon"), zeile(672, 128, "privatentnahme")] })).toEqual([]);
    // Weder je Zeile noch je Satz: abgewiesen
    expect(dauerbelegProbleme({ ...vorlage, amounts: [zeile(2_689, 510, "telefon"), zeile(671, 129, "privatentnahme")] })).toEqual([KLEINBETRAG_AUFTEILUNG]);
  });
});

describe("Dauerbelege: Verweis des Privatanteils in der Vorlage (#1975)", () => {
  const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: true, kleinbetrag: false };
  const telefon = { taxRate: 1900 as const, net: 3_000, tax: 570, category: "telefon" as const, key: "a" };
  const entnahme = { taxRate: 1900 as const, net: 1_000, tax: 190, category: "privatentnahme" as const, key: "b", parentKey: "a" };

  it("zeigt auf eine vorhandene Zeile, die selbst keine Entnahme ist, mit demselben Satz", () => {
    const probleme = (amounts: Parameters<typeof dauerbelegProbleme>[0]["amounts"]) => dauerbelegProbleme({ ...vorlage, amounts });
    expect(probleme([telefon, entnahme])).toEqual([]);
    // Zeilen verschoben: der Verweis hängt am Schlüssel, nicht am Platz
    expect(probleme([entnahme, telefon])).toEqual([]);
    expect(probleme([telefon, { ...entnahme, parentKey: "gibt-es-nicht" }])).toEqual([
      "Position 2: Der Privatanteil verweist auf keine andere Position dieser Vorlage",
    ]);
    expect(probleme([telefon, { ...entnahme, taxRate: 700 }])).toEqual(["Position 2: Ein Privatanteil hat den Steuersatz seiner Position"]);
    expect(probleme([telefon, entnahme, { ...entnahme, key: "c", parentKey: "b" }])).toContain(
      "Position 3: Ein Privatanteil gehört zu einer Position, die selbst keine Entnahme ist",
    );
    expect(
      probleme([
        { ...telefon, parentKey: "b" },
        { ...entnahme, parentKey: null },
      ]),
    ).toContain("Position 1: Nur eine Privatentnahme kann zu einer anderen Position gehören");
    expect(probleme([telefon, { ...entnahme, key: "a" }])).toEqual(["Jede Position der Vorlage braucht einen eigenen Schlüssel."]);
  });

  it("ohne Verweis bleibt eine Entnahme gültig; der Lauf setzt dann keinen Platz", () => {
    const ohne = { ...entnahme, parentKey: undefined };
    expect(dauerbelegProbleme({ ...vorlage, amounts: [telefon, ohne] })).toEqual([]);
    expect(dauerbelegPositionen({ amounts: [telefon, ohne] }).map((p) => p.parentId)).toEqual([undefined, undefined]);
  });
});

describe("Dauerbelege: Platzhalter (#2855)", () => {
  it("Bezug ist der Termin: Quartal, Monat und Jahr des Belegs", () => {
    expect(dauerbelegText("Prämie {quartal} {jahr}", "2026-12-10")).toBe("Prämie Q4 2026");
    expect(dauerbelegText("Miete {monat} {jahr}", "2026-03-31")).toBe("Miete März 2026");
    expect(dauerbelegText("{zeitraum}", "2027-01-15")).toBe("Januar 2027");
  });

  it("ein Text ohne Platzhalter bleibt, wie er ist", () => {
    expect(dauerbelegText("MV-2026-17", "2026-08-31")).toBe("MV-2026-17");
    expect(dauerbelegText("", "2026-08-31")).toBe("");
  });
});

describe("Dauerbelege: Termine", () => {
  it("Monatsende: der 31. wird im Februar zum 28. und springt danach zurück", () => {
    expect(vorschauTermine(monatlich("2026-01-31"), 4)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  it("Schaltjahr: 29. Februar 2028, im Folgejahr der 28., 2032 wieder der 29.", () => {
    expect(vorschauTermine(monatlich("2028-01-31"), 3)).toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
    const jaehrlich = { nextDate: "2028-02-29", recurrence: "P1Y" as const, anchorDay: 29, endDate: null };
    expect(vorschauTermine(jaehrlich, 5)).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  });

  it("vierteljährlich und halbjährlich vom Monatsende", () => {
    const quartal = { nextDate: "2026-11-30", recurrence: "P3M" as const, anchorDay: 30, endDate: null };
    expect(vorschauTermine(quartal, 3)).toEqual(["2026-11-30", "2027-02-28", "2027-05-30"]);
    const halbjahr = { nextDate: "2026-08-31", recurrence: "P6M" as const, anchorDay: 31, endDate: null };
    expect(vorschauTermine(halbjahr, 3)).toEqual(["2026-08-31", "2027-02-28", "2027-08-31"]);
  });

  it("holt verpasste Termine nach, aber nicht über das Ende hinaus", () => {
    expect(faelligeTermine(monatlich("2026-08-01"), "2026-11-05")).toEqual(["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
    expect(faelligeTermine(monatlich("2026-08-01", 1, "2026-09-30"), "2026-11-05")).toEqual(["2026-08-01", "2026-09-01"]);
    expect(faelligeTermine(monatlich("2026-12-01"), "2026-11-05")).toEqual([]);
    // Am Tag des Termins ist er fällig
    expect(faelligeTermine(monatlich("2026-11-05"), "2026-11-05")).toEqual(["2026-11-05"]);
  });

  it("Vorschau endet am Enddatum", () => {
    expect(vorschauTermine(monatlich("2026-11-01", 1, "2027-01-15"), 12)).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
  });

  it("Folgetermin über den Jahreswechsel", () => {
    expect(folgeTermin("2026-12-31", { recurrence: "P1M", anchorDay: 31 })).toBe("2027-01-31");
    expect(folgeTermin("2026-11-15", { recurrence: "P1Y", anchorDay: 15 })).toBe("2027-11-15");
  });

  it("nach einer Pause: erster Termin am oder nach dem Stichtag", () => {
    expect(terminAbStichtag(monatlich("2026-06-01"), "2026-11-05")).toBe("2026-12-01");
    expect(terminAbStichtag(monatlich("2026-06-01"), "2026-11-01")).toBe("2026-11-01");
    expect(terminAbStichtag(monatlich("2027-01-01"), "2026-11-05")).toBe("2027-01-01");
    expect(terminAbStichtag(monatlich("2026-01-31"), "2026-02-10")).toBe("2026-02-28");
  });

  it("Periode ist der Monatserste, unabhängig vom Tag", () => {
    expect(dauerbelegPeriode("2026-11-03", "P1M")).toBe("2026-11-01");
    expect(dauerbelegPeriode("2028-02-29", "P1Y")).toBe("2028-02-01");
  });

  it("bei Wochen ist die Periode der Termin selbst, damit mehrere Belege im Monat entstehen (#1691)", () => {
    expect(dauerbelegPeriode("2026-11-03", "P1W")).toBe("2026-11-03");
    const woechentlich = { nextDate: "2026-11-23", recurrence: "P1W" as const, anchorDay: 23, endDate: null };
    const termine = faelligeTermine(woechentlich, "2027-01-04");
    expect(termine).toEqual(["2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04"]);
    expect(new Set(termine.map((t) => dauerbelegPeriode(t, "P1W"))).size).toBe(termine.length);
    expect(folgeTermin("2026-12-28", { recurrence: "P2W", anchorDay: 28 })).toBe("2027-01-11");
    expect(vorschauTermine({ nextDate: "2026-12-14", recurrence: "P4W", anchorDay: 14, endDate: null }, 3)).toEqual(["2026-12-14", "2027-01-11", "2027-02-08"]);
    expect(terminAbStichtag({ nextDate: "2026-11-02", recurrence: "P2W", anchorDay: 2 }, "2026-11-20")).toBe("2026-11-30");
  });

  it("alle 2 Monate am Ankertag", () => {
    expect(vorschauTermine({ nextDate: "2026-12-31", recurrence: "P2M", anchorDay: 31, endDate: null }, 3)).toEqual(["2026-12-31", "2027-02-28", "2027-04-30"]);
  });

  it("Fälligkeit: Termin plus Tage, über Monats- und Jahresgrenzen", () => {
    expect(dauerbelegFaellig("2026-11-01", 0)).toBe("2026-11-01");
    expect(dauerbelegFaellig("2026-11-01", 3)).toBe("2026-11-04");
    expect(dauerbelegFaellig("2026-12-30", 3)).toBe("2027-01-02");
    expect(dauerbelegFaellig("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("Dauerbelege: Prüfung der Vorlage", () => {
  const vorlage = {
    nextDate: "2026-12-01",
    endDate: null,
    amounts: [{ taxRate: 1900 as const, net: 100000, tax: 19000, category: "telefon" as const }],
    taxShown: true,
    kleinbetrag: false,
  };

  it("Kleinbetragsrechnung (#1101): Endbetrag mit Steuersatz bis 250 € je Termin, Haben teilt ihn auf (§ 33, § 35 Abs. 1 UStDV)", () => {
    const klein = { ...vorlage, taxShown: false, kleinbetrag: true };
    // 11,90 € zu 19 % → 10,00 € + 1,90 €
    expect(dauerbelegProbleme({ ...klein, amounts: [{ taxRate: 1900, net: 1000, tax: 190, category: "telefon" }] })).toEqual([]);
    // Genau 250,00 € brutto ist erlaubt, ein Cent mehr nicht; die Grenze gilt für den Termin, über alle Sätze
    expect(dauerbelegProbleme({ ...klein, amounts: [{ taxRate: 1900, net: 21008, tax: 3992, category: "telefon" }] })).toEqual([]);
    expect(dauerbelegProbleme({ ...klein, amounts: [{ taxRate: 1900, net: 21009, tax: 3992, category: "telefon" }] })).toEqual([KLEINBETRAG_HINWEIS]);
    expect(
      dauerbelegProbleme({
        ...klein,
        amounts: [
          { taxRate: 1900, net: 16807, tax: 3193, category: "telefon" },
          { taxRate: 700, net: 4674, tax: 327, category: "telefon" },
        ],
      }),
    ).toEqual([KLEINBETRAG_HINWEIS]);
    // Netto und Steuer müssen die Aufteilung des Endbetrags sein, nicht frei gewählt
    expect(dauerbelegProbleme({ ...klein, amounts: [{ taxRate: 1900, net: 1100, tax: 90, category: "telefon" }] })).toEqual([KLEINBETRAG_AUFTEILUNG]);
    // Nur eins von beidem: Steuerausweis oder Kleinbetragsrechnung
    expect(dauerbelegProbleme({ ...klein, taxShown: true, amounts: [{ taxRate: 1900, net: 1000, tax: 190, category: "telefon" }] })).toEqual([
      "Entweder weist das Dokument die Steuer aus, oder es ist eine Kleinbetragsrechnung.",
    ]);
  });

  it("Vorsteuer nur mit Dokument mit Steuerausweis", () => {
    expect(dauerbelegProbleme(vorlage)).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false })).toEqual([VORSTEUER_HINWEIS]);
    // Ohne Steuerausweis mit 0 %: in Ordnung (Wohnraummiete, Versicherung)
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false, amounts: [{ taxRate: 0, net: 85000, tax: 0, category: "telefon" }] })).toEqual([]);
  });

  it("Ende vor dem Termin, Anlagegut, leere Beträge, Gutschrift, Satz doppelt", () => {
    expect(dauerbelegProbleme({ ...vorlage, endDate: "2026-11-30" })).toContain("Das Ende liegt vor dem nächsten Termin.");
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: 100, tax: 19, category: "anlage" }] })[0]).toMatch(/Anlagegüter/);
    expect(dauerbelegProbleme({ ...vorlage, amounts: [] })).toContain("Beträge fehlen.");
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ taxRate: 1900, net: -100, tax: -19, category: "telefon" }] })[0]).toMatch(/Gutschriften/);
    expect(
      dauerbelegProbleme({
        ...vorlage,
        amounts: [
          { taxRate: 1900, net: 1, tax: 0, category: "telefon" },
          { taxRate: 1900, net: 2, tax: 0, category: "telefon" },
        ],
      }),
    ).toContain("Jeder Steuersatz nur einmal je Kategorie oder eigenem Konto.");
    // Ein eigenes Konto steht für sich: neben seiner Kategorie und neben einem anderen Konto, aber nicht doppelt (#3673)
    const amKonto = (...konten: (string | null)[]) =>
      dauerbelegProbleme({ ...vorlage, amounts: konten.map((ownAccountId) => ({ taxRate: 1900, net: 100, tax: 19, category: "telefon", ownAccountId })) });
    expect(amKonto(null, "mobilfunk", "festnetz")).toEqual([]);
    expect(amKonto("mobilfunk", "mobilfunk")).toEqual(["Jeder Steuersatz nur einmal je Kategorie oder eigenem Konto."]);
    // Eine Entnahmezeile steht neben der betrieblichen Zeile mit demselben Satz (#1975)
    expect(
      dauerbelegProbleme({
        ...vorlage,
        amounts: [
          { taxRate: 1900, net: 4_000, tax: 760, category: "telefon" },
          { taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme" },
        ],
      }),
    ).toEqual([]);
  });

  it("Vertragsbeginn nach dem Ende wird abgewiesen, ein Termin davor nicht (#3274)", () => {
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2026-12-01", endDate: "2026-12-31" })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2027-01-01", endDate: "2026-12-31" })).toEqual(["Der Vertragsbeginn liegt nach dem Ende."]);
    // Ohne Ende oder ohne Beginn gibt es kein Paar; der Lauf bleibt unberührt, ein Termin vor dem Beginn ist in Ordnung
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2027-01-01", endDate: null })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, startDate: null, endDate: "2026-12-31" })).toEqual([]);
    // Auch die Mindestlaufzeit endet nicht vor dem Beginn (#4050); am selben Tag und ohne Beginn geht es
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2027-05-01", minTermEnd: "2027-04-30" })).toEqual([
      "Die Mindestlaufzeit endet vor dem Vertragsbeginn.",
    ]);
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2027-05-01", minTermEnd: "2027-05-01" })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, startDate: null, minTermEnd: "2027-04-30" })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, startDate: "2027-01-01", nextDate: "2026-12-01" })).toEqual([]);
  });

  it("Summen", () => {
    expect(
      dauerbelegSummen([
        { taxRate: 1900, net: 100000, tax: 19000, category: "telefon" },
        { taxRate: 0, net: 5000, tax: 0, category: "telefon" },
      ]),
    ).toEqual({ net: 105000, tax: 19000, gross: 124000 });
  });
});

describe("Fläche an der Position der Vorlage (#2812)", () => {
  const flaeche = { kind: "area" as const, business: 14_770, total: 80_420 };
  // Miete 1.190,00 € brutto zu 19 %, 14,77 von 80,42 qm betrieblich: 18,37 % betrieblich, 81,63 % privat
  const miete = { taxRate: 1900 as const, net: 18_370, tax: 3_490, category: "miete" as const, description: "Miete betrieblich", key: "a" };
  const entnahme = {
    taxRate: 1900 as const,
    net: 81_630,
    tax: 15_510,
    category: "privatentnahme" as const,
    key: "b",
    parentKey: "a",
    allocation: flaeche,
  };

  it("der Lauf gibt die Fläche mit der Position an den Beleg", () => {
    expect(dauerbelegPositionen({ amounts: [miete, entnahme] })).toEqual([
      { category: "miete", description: "Miete betrieblich", taxRate: 1900, net: 18_370, tax: 3_490 },
      {
        category: "privatentnahme",
        description: "",
        taxRate: 1900,
        net: 81_630,
        tax: 15_510,
        parentId: 1,
        allocation: flaeche,
      },
    ]);
  });

  it("ohne Fläche bleibt die Zeile, wie sie war", () => {
    const ohne = { ...entnahme, allocation: undefined };
    expect(dauerbelegPositionen({ amounts: [miete, ohne] })[1]).toEqual({
      category: "privatentnahme",
      description: "",
      taxRate: 1900,
      net: 81_630,
      tax: 15_510,
      parentId: 1,
    });
  });

  it("eine Fläche gibt es nur an einer Entnahme unter Miete", () => {
    const vorlage = { nextDate: "2026-09-01", endDate: null, taxShown: true, kleinbetrag: false };
    expect(dauerbelegProbleme({ ...vorlage, amounts: [miete, entnahme] })).toEqual([]);
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ ...miete, allocation: flaeche }, entnahme] })).toContain(
      "Position 1: Eine Fläche gibt es nur an einem Privatanteil",
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: [{ ...miete, category: "telefon" }, entnahme] })).toContain(
      "Position 2: Für Telefon gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer",
    );
  });

  it("auch eine Zeile ohne Betrag wird geprüft, obwohl der Lauf sie weglässt (#2812)", () => {
    const vorlage = { nextDate: "2026-09-01", endDate: null, taxShown: true, kleinbetrag: false };
    // Eine Telefonzeile zu 0,00 € mit Fläche: Der Lauf nimmt sie nicht mit, gespeichert würde die ungültige Fläche trotzdem
    const leer = { taxRate: 700 as const, net: 0, tax: 0, category: "telefon" as const, key: "c", allocation: flaeche };
    expect(dauerbelegPositionen({ amounts: [miete, leer] }).map((p) => p.net)).toEqual([18_370]);
    expect(dauerbelegProbleme({ ...vorlage, amounts: [miete, leer] })).toContain("Position 2: Eine Fläche gibt es nur an einem Privatanteil");
    // Ohne Fläche ist die Zeile ohne Betrag in Ordnung; sie fällt nur aus dem Beleg
    expect(dauerbelegProbleme({ ...vorlage, amounts: [miete, { ...leer, allocation: undefined }] })).toEqual([]);
  });
});

describe("Zwei Entnahmen nach Fläche mit demselben Satz (#355)", () => {
  const flaeche = { kind: "area" as const, business: 14_770, total: 80_420 };
  const vorlage = { nextDate: "2026-09-01", endDate: null, kleinbetrag: false };
  // Miete und Arbeitszimmer je mit Privatanteil nach Fläche: Jede Entnahme gehört zu ihrer Position, der Satz zählt je Position
  const zeilen = (rate: 0 | 1900, tax: (net: number) => number) => [
    { taxRate: rate, net: 18_370, tax: tax(18_370), category: "miete" as const, key: "a" },
    { taxRate: rate, net: 81_630, tax: tax(81_630), category: "privatentnahme" as const, key: "b", parentKey: "a", allocation: flaeche },
    { taxRate: rate, net: 1_837, tax: tax(1_837), category: "arbeitszimmer" as const, key: "c" },
    { taxRate: rate, net: 8_163, tax: tax(8_163), category: "privatentnahme" as const, key: "d", parentKey: "c", allocation: flaeche },
  ];

  it("mit Steuerausweis zu 19 %", () => {
    expect(dauerbelegProbleme({ ...vorlage, taxShown: true, amounts: zeilen(1900, (net) => Math.round(net * 0.19)) })).toEqual([]);
  });

  it("„Nicht ausgewiesen“: beide zu 0 %", () => {
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false, amounts: zeilen(0, () => 0) })).toEqual([]);
  });

  it("Kleinbetragsrechnung: jede Position mit ihrer Entnahme gerundet, wie das Formular teilt (Codex)", () => {
    // Miete 100,00 € und Arbeitszimmer 20,02 € brutto zu 19 %: je Position 15,97 € und 3,20 €, zusammen 19,17 €; je Satz
    // gerundet wären es 19,16 €. Das Formular rundet je Position und teilt danach nach Fläche
    const teile = (gross: number, key: string, parent: string, category: "miete" | "arbeitszimmer") => {
      const tax = taxIncluded(gross, 1900);
      const t = flaechenTeile([{ betrag: { net: gross - tax, tax }, allocation: flaeche }])[0]!;
      return [
        { taxRate: 1900 as const, ...t.business, category, key },
        { taxRate: 1900 as const, ...t.private, category: "privatentnahme" as const, key: parent, parentKey: key, allocation: flaeche },
      ];
    };
    const amounts = [...teile(10_000, "a", "b", "miete"), ...teile(2_002, "c", "d", "arbeitszimmer")];
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false, kleinbetrag: true, amounts })).toEqual([]);
  });

  it("doppelt bleibt doppelt: zwei Entnahmen an einer Position, zwei Mieten zum selben Satz", () => {
    const [miete, entnahme] = zeilen(0, () => 0);
    const zweite = { ...entnahme!, key: "e", allocation: undefined };
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false, amounts: [miete!, entnahme!, zweite] })).toContain("Position 1 hat mehr als einen Privatanteil");
    expect(dauerbelegProbleme({ ...vorlage, taxShown: false, amounts: [miete!, { ...miete!, key: "f" }] })).toContain(
      "Jeder Steuersatz nur einmal je Kategorie oder eigenem Konto.",
    );
  });
});

describe("Dauerbelege: Bescheid des Zolls steht allein (#355)", () => {
  const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: false };
  const zoll = { taxRate: 0 as const, net: 1_000, tax: 0, category: "einfuhrumsatzsteuer" as const };

  it("ein reiner Bescheid geht, gemischt mit einer anderen Kategorie nicht", () => {
    expect(dauerbelegProbleme({ ...vorlage, amounts: [zoll] })).not.toContain(EINFUHR_NICHT_AUFTEILEN);
    expect(dauerbelegProbleme({ ...vorlage, amounts: [zoll, { taxRate: 0, net: 10_000, tax: 0, category: "miete" }] })).toContain(EINFUHR_NICHT_AUFTEILEN);
  });
});
