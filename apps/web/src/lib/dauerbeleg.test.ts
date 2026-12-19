import { describe, expect, it } from "vitest";
import { type DauerbelegBetrag, dauerbelegProbleme, dauerbelegSummen, KLEINBETRAG_AUFTEILUNG, parseEuro } from "@haben/core";
import { aendereBetragszeile, betragszeileAus, betragszeileAusVorlage, kleinbetraegeAus, steuerausweisUmschalten } from "./betragszeile.ts";
import {
  aendereVorlagenZeile,
  dauerbelegPlatzhalter,
  anteilMitFlaeche,
  ankerMitTermin,
  ankertagAus,
  flaechenBetraege,
  formularBetraege,
  kategorienDerVorlage,
  naechsteTermine,
  neuePosition,
  ohneSteuerausweis,
  ohneSteuerausweisBeimLaden,
  steuerausweisZurueck,
  nullNebenBetrag,
  satzSchonDarueber,
  satzVergeben,
  startMitTermin,
  vorlagenBetraege,
  type VorlagenBetrag,
  zeilenAusVorlage,
  zeitraumText,
} from "./dauerbeleg.ts";

/* Beträge einer Dauerbeleg-Vorlage beim Speichern (#1975): Was das Formular schickt, entscheidet, welche Positionen der
 * nächste Beleg bucht. Telefon 30,00 € + 5,70 € und eine Privatentnahme 10,00 € + 1,90 € je Monat. */

const zeilen = [
  { taxRate: 1900 as const, net: 3_000, tax: 570 },
  { taxRate: 1900 as const, net: 1_000, tax: 190 },
];

describe("Beträge einer Dauerbeleg-Vorlage beim Speichern (#1975, #355)", () => {
  it("jede Zeile behält ihre eigene Kategorie und Beschreibung; Netto, Steuer und Satz gehen unverändert durch", () => {
    const gespeichert = vorlagenBetraege(zeilen, [
      { category: "telefon", description: "Telefon betrieblich" },
      { category: "privatentnahme", description: "25 % privat" },
    ]);
    expect(gespeichert.map((a) => [a.category, a.description])).toEqual([
      ["telefon", "Telefon betrieblich"],
      ["privatentnahme", "25 % privat"],
    ]);
    expect(gespeichert.map((a) => [a.taxRate, a.net, a.tax])).toEqual([
      [1900, 3_000, 570],
      [1900, 1_000, 190],
    ]);
  });
});

describe("Vorlage mit Positionen laden und unverändert speichern (#1975)", () => {
  it("behält Kategorie und Beschreibung jeder Zeile, auch die der Entnahme", () => {
    // So lädt das Formular eine gespeicherte Vorlage (betragszeileAusVorlage) und schickt sie ohne Änderung zurück.
    // Fiele die Kategorie beim Laden weg, bekäme die Entnahme die Kategorie der Vorlage und würde betrieblich gebucht.
    const gespeichert = [
      { taxRate: 1900 as const, net: 3_000, tax: 570, category: "telefon", description: "Telefon betrieblich" },
      { taxRate: 1900 as const, net: 1_000, tax: 190, category: "privatentnahme", description: "25 % privat" },
    ];
    const formular = gespeichert.map((a, i) => betragszeileAusVorlage(i, a, true));
    const wieder = vorlagenBetraege(gespeichert, formular);
    expect(wieder.map((a) => [a.category, a.description])).toEqual([
      ["telefon", "Telefon betrieblich"],
      ["privatentnahme", "25 % privat"],
    ]);
  });
});

describe("Schlüssel und Verweis der Entnahme beim Speichern (#1975)", () => {
  const a = "0b7c6a43-4a43-4f0e-9a26-3a3c1f5b2a01";
  const b = "0b7c6a43-4a43-4f0e-9a26-3a3c1f5b2a02";

  it("gehen unverändert mit, auch wenn die Zeilen anders stehen", () => {
    const gespeichert = vorlagenBetraege(
      [zeilen[1]!, zeilen[0]!],
      [
        { category: "privatentnahme", zeilenKey: b, parentKey: a },
        { category: "telefon", zeilenKey: a },
      ],
    );
    expect(gespeichert.map((z) => [z.key, z.parentKey])).toEqual([
      [b, a],
      [a, undefined],
    ]);
  });

  it("ein Verweis, der nicht mehr passt, fällt weg: Zeile entfernt, anderer Satz", () => {
    const ohneZeile = vorlagenBetraege([zeilen[1]!], [{ category: "privatentnahme", zeilenKey: b, parentKey: a }]);
    expect(ohneZeile[0]).not.toHaveProperty("parentKey");
    const andererSatz = vorlagenBetraege(
      [zeilen[0]!, { ...zeilen[1]!, taxRate: 700 as const }],
      [
        { category: "telefon", zeilenKey: a },
        { category: "privatentnahme", zeilenKey: b, parentKey: a },
      ],
    );
    expect(andererSatz[1]).not.toHaveProperty("parentKey");
  });

  it("ein Verweis, der nicht mehr passt, nimmt seine Fläche mit (#2812)", () => {
    // Die Fläche gehört an eine Entnahme mit Verweis: Bleibt der Verweis nicht, darf die Fläche nicht stehen bleiben, sonst
    // weist der Server den gespeicherten Stand als „Eine Fläche gibt es nur an einem Privatanteil“ ab.
    const flaeche = { kind: "area" as const, business: 14_770, total: 80_420 };
    const gespeichert = vorlagenBetraege(
      [
        { taxRate: 1900 as const, net: 18_370, tax: 3_490 },
        { taxRate: 700 as const, net: 81_630, tax: 15_510 },
      ],
      [
        { category: "miete", zeilenKey: a },
        { category: "privatentnahme", zeilenKey: b, parentKey: a, allocation: flaeche },
      ],
    );
    expect(gespeichert[1]).not.toHaveProperty("parentKey");
    expect(gespeichert[1]).not.toHaveProperty("allocation");
  });

  it("überstehen Laden und unverändertes Speichern im Formular", () => {
    const geladen = [
      { taxRate: 1900 as const, net: 3_000, tax: 570, category: "telefon", key: a },
      { taxRate: 1900 as const, net: 1_000, tax: 190, category: "privatentnahme", key: b, parentKey: a },
    ];
    const formular = geladen.map((z, i) => betragszeileAusVorlage(i + 1, z, true));
    const wieder = vorlagenBetraege(geladen, formular);
    expect(wieder.map((z) => [z.key, z.parentKey])).toEqual([
      [a, undefined],
      [b, a],
    ]);
  });
});

/*
 * Umgestellte Vorlagen im Formular (#1975): Laden und unverändert speichern ergibt dieselben Zeilen, wie die Migration sie
 * schrieb. So liest das Formular die Felder beim Speichern (betragAus in DauerbelegForm.tsx).
 */
type Gespeichert = {
  taxRate: 1900 | 700 | 0;
  net: number;
  tax: number;
  category: string;
  description: string;
  key: string;
  parentKey?: string;
  allocation?: { kind: "area"; business: number; total: number } | null;
};

function ladenUndSpeichern(gespeichert: Gespeichert[], nachweis: "ausweis" | "kleinbetrag") {
  const formular = gespeichert.map((a, i) => betragszeileAusVorlage(i + 1, a, true, nullNebenBetrag(gespeichert, i)));
  const fehler = formular.map((_, i) => satzSchonDarueber(formular, i));
  const klein = kleinbetraegeAus(formular);
  // Die Betragszeile kennt am Beleg auch einen eigenen Satz (#696); die Vorlage nimmt wie DauerbelegForm nur 19, 7 und 0 %
  const betraege = formular.map((z, i) => {
    const taxRate = z.taxRate as VorlagenBetrag["taxRate"];
    return nachweis === "kleinbetrag" ? { taxRate, ...klein[i]! } : { taxRate, net: parseEuro(z.net)!, tax: parseEuro(z.tax)! };
  });
  return { fehler, gespeichert: vorlagenBetraege(betraege, formular) };
}

describe("Umgestellte Vorlage laden und unverändert speichern (#1975)", () => {
  const k = (n: number) => `0b7c6a43-4a43-4f0e-9a26-3a3c1f5b2a0${n}`;

  it("40 % privat: dieselben Beträge, Schlüssel und Verweise; der Satz der Entnahme ist kein doppelter Satz", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 2_528, tax: 480, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 1_685, tax: 320, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
      { taxRate: 700, net: 600, tax: 42, category: "telefon", description: "", key: k(3) },
      { taxRate: 700, net: 400, tax: 28, category: "privatentnahme", description: "", key: k(4), parentKey: k(3) },
    ];
    const { fehler, gespeichert } = ladenUndSpeichern(migriert, "ausweis");
    expect(fehler).toEqual([false, false, false, false]);
    expect(gespeichert).toEqual(migriert);
  });

  it("100 % privat: die betriebliche Zeile ohne Betrag steht mit 0,00 da und bleibt", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 0, tax: 0, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
    ];
    expect(betragszeileAusVorlage(1, migriert[0]!, true, nullNebenBetrag(migriert, 0)).net).toBe("0,00");
    expect(ladenUndSpeichern(migriert, "ausweis").gespeichert).toEqual(migriert);
  });

  it("Kleinbetragsrechnung 39,99 € mit 20 % privat: die Steuer bleibt auf den Cent, je Zeile neu aufgeteilt wiche sie ab", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 2_689, tax: 510, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 672, tax: 128, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
    ];
    expect(ladenUndSpeichern(migriert, "kleinbetrag").gespeichert).toEqual(migriert);
  });

  it("Kleinbetragsrechnung 39,99 € mit 20 % privat, ein Endbetrag geändert: der Satz wird je Zeile neu aufgeteilt und lässt sich speichern", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 2_689, tax: 510, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 672, tax: 128, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
    ];
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    const mitEndbetrag = (i: number, gross: string) => {
      const formular = migriert.map((a, j) => betragszeileAusVorlage(j + 1, a, true, nullNebenBetrag(migriert, j)));
      formular[i] = { ...formular[i]!, gross };
      const klein = kleinbetraegeAus(formular);
      return vorlagenBetraege(
        formular.map((z, j) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], ...klein[j]! })),
        formular,
      );
    };
    // Betriebliche Zeile 32,99 €, 32,04 €, 30,04 € (je Satz zusammen wiche die Steuer um einen Cent ab), oder nur die Entnahme
    for (const [i, gross] of [
      [0, "32,99"],
      [0, "32,04"],
      [0, "30,04"],
      [1, "8,04"],
    ] as const) {
      const amounts = mitEndbetrag(i, gross);
      expect(dauerbelegProbleme({ ...vorlage, amounts: amounts as DauerbelegBetrag[] }), `${gross}`).not.toContain(KLEINBETRAG_AUFTEILUNG);
      expect(amounts.map((a) => [a.key, a.parentKey])).toEqual([
        [k(1), undefined],
        [k(2), k(1)],
      ]);
    }
    // Je Zeile aufgeteilt wie am Beleg: 32,99 € → 27,72 € + 5,27 €, die unveränderte Entnahme 8,00 € → 6,72 € + 1,28 €
    expect(mitEndbetrag(0, "32,99").map((a) => [a.net, a.tax])).toEqual([
      [2_772, 527],
      [672, 128],
    ]);
  });

  it("Kleinbetragsrechnung 39,99 € mit 20 % privat, Entnahmezeile entfernt: verbleibende Zeile wird neu aufgeteilt und lässt sich speichern", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 2_689, tax: 510, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 672, tax: 128, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
    ];
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    const formular = migriert.map((a, j) => betragszeileAusVorlage(j + 1, a, true, nullNebenBetrag(migriert, j))).slice(0, 1);
    const klein = kleinbetraegeAus(formular);
    const amounts = vorlagenBetraege(
      formular.map((z, j) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], ...klein[j]! })),
      formular,
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: amounts as DauerbelegBetrag[] })).not.toContain(KLEINBETRAG_AUFTEILUNG);
    // 31,99 € zu 19 % → 26,88 € + 5,11 € (nicht mehr die gespeicherten 26,89 € + 5,10 €)
    expect(amounts.map((a) => [a.net, a.tax])).toEqual([[2_688, 511]]);
  });

  it("Kleinbetragsrechnung 39,99 € mit 20 % privat, Steuersatz der Entnahme geändert: alter Satz wird neu aufgeteilt und lässt sich speichern", () => {
    const migriert: Gespeichert[] = [
      { taxRate: 1900, net: 2_689, tax: 510, category: "telefon", description: "", key: k(1) },
      { taxRate: 1900, net: 672, tax: 128, category: "privatentnahme", description: "", key: k(2), parentKey: k(1) },
    ];
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    const formular = migriert.map((a, j) => betragszeileAusVorlage(j + 1, a, true, nullNebenBetrag(migriert, j)));
    formular[1] = { ...formular[1]!, taxRate: 700 };
    const klein = kleinbetraegeAus(formular);
    const amounts = vorlagenBetraege(
      formular.map((z, j) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], ...klein[j]! })),
      formular,
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: amounts as DauerbelegBetrag[] })).not.toContain(KLEINBETRAG_AUFTEILUNG);
    expect(amounts.map((a) => [a.taxRate, a.net, a.tax])).toEqual([
      [1900, 2_688, 511],
      [700, 748, 52],
    ]);
  });

  it("Vorlage mit Steuerausweis und 1 Cent Abweichung auf Kleinbetragsrechnung umgestellt: wird aus dem Endbetrag neu aufgeteilt", () => {
    const ausweis: Gespeichert[] = [{ taxRate: 1900, net: 3_362, tax: 637, category: "telefon", description: "", key: k(1) }];
    const vorlage = { nextDate: "2026-12-01", endDate: null, taxShown: false, kleinbetrag: true };
    const formular = ausweis.map((a, j) => betragszeileAusVorlage(j + 1, a, true));
    const klein = kleinbetraegeAus(formular);
    const amounts = vorlagenBetraege(
      formular.map((z, j) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], ...klein[j]! })),
      formular,
    );
    expect(dauerbelegProbleme({ ...vorlage, amounts: amounts as DauerbelegBetrag[] })).not.toContain(KLEINBETRAG_AUFTEILUNG);
    // 39,99 € zu 19 % → 33,61 € + 6,38 € (nicht die gespeicherten 33,62 € + 6,37 €)
    expect(amounts.map((a) => [a.net, a.tax])).toEqual([[3_361, 638]]);
  });

  it("derselbe Satz zweimal in derselben Kategorie bleibt ein Fehler, eine Zeile ohne Kategorie stößt sich an nichts", () => {
    expect(
      satzSchonDarueber(
        [
          { taxRate: 1900, category: "telefon" },
          { taxRate: 1900, category: "telefon" },
        ],
        1,
      ),
    ).toBe(true);
    expect(
      satzSchonDarueber(
        [
          { taxRate: 1900, category: "telefon" },
          { taxRate: 1900, category: "internet" },
        ],
        1,
      ),
    ).toBe(false);
    expect(satzSchonDarueber([{ taxRate: 1900, category: "telefon" }, { taxRate: 1900 }], 1)).toBe(false);
  });

  it("ein Satz ist je Kategorie vergeben, nicht im ganzen Formular (#2816)", () => {
    const zeilen = [{ taxRate: 1900, category: "telefon" }, { taxRate: 1900, category: "internet" }, { taxRate: 700 }];
    // Telefon 19 % und Internet 19 % stehen nebeneinander
    expect(satzVergeben(zeilen, 1900, "telefon")).toBe(true);
    expect(satzVergeben(zeilen, 700, "telefon")).toBe(false);
    // Eine Zeile ohne Kategorie belegt keinen Satz
    expect(satzVergeben(zeilen, 700, "internet")).toBe(false);
    // Die Zeile selbst zählt nicht: Ihre eigene Auswahl bleibt stehen
    expect(satzVergeben(zeilen, 1900, "telefon", 0)).toBe(false);
  });
});

describe("Fläche an der Position der Vorlage (#2812)", () => {
  const flaeche = { business: "14,77", total: "80,42" };
  const allocation = { kind: "area" as const, business: 14_770, total: 80_420 };
  const MIETE = "aaaaaaaa-1111-4111-8111-111111111111";
  const ENTNAHME = "bbbbbbbb-2222-4222-8222-222222222222";

  it("teilt die Position an der Fläche: 18,37 % betrieblich, 81,63 % privat", () => {
    const { betraege, allocation: jeZeile } = flaechenBetraege(
      [
        { taxRate: 1900 as const, net: 100_000, tax: 19_000 },
        { taxRate: 1900 as const, net: 0, tax: 0 },
      ],
      [
        { zeilenKey: MIETE, category: "miete" },
        { zeilenKey: ENTNAHME, category: "privatentnahme", parentKey: MIETE, flaeche },
      ],
    );
    // Zusammen wieder die eingegebene Zeile: 1.000,00 € netto und 190,00 € Vorsteuer
    expect(betraege.map((b) => [b.net, b.tax])).toEqual([
      [18_370, 3_490],
      [81_630, 15_510],
    ]);
    expect(jeZeile).toEqual([null, allocation]);
  });

  // Funktionsprobe, keine speicherbare Vorlage: Zwei Zeilen desselben Satzes weist das Formular ab („Jeder Steuersatz nur
  // einmal je Kategorie.", dauerbelegProbleme) — zwei Flächenzeilen sind beide `privatentnahme|1900`. Ein Dauerbeleg bleibt
  // deshalb eine Zeile je Satz, und die Gruppenrundung ist dort folgenlos. Geprüft wird hier `flaechenBetraege` selbst: Seine
  // `flaechenTeile` tragen dieselbe Gruppenregel wie der Beleg (docs/adr/privatanteil-rundung.md).
  it("rundet zwei Flächenzeilen desselben Satzes einmal aus der Summe (#3035, Funktionsprobe)", () => {
    const ZWEITE = "cccccccc-3333-4333-8333-333333333333";
    const DRITTE = "dddddddd-4444-4444-8444-444444444444";
    const achtel = { business: "12", total: "64" };
    // Zwei Zeilen à 12,08 € brutto zu 19 %, jede zu 81,25 % privat: je Position 9,815 € = 9,82 €, über die Summe 9,81 €
    const { betraege } = flaechenBetraege(
      [
        { taxRate: 1900 as const, net: 1_015, tax: 193 },
        { taxRate: 1900 as const, net: 1_015, tax: 193 },
        { taxRate: 1900 as const, net: 0, tax: 0 },
        { taxRate: 1900 as const, net: 0, tax: 0 },
      ],
      [
        { zeilenKey: MIETE, category: "miete" },
        { zeilenKey: ZWEITE, category: "miete" },
        { zeilenKey: ENTNAHME, category: "privatentnahme", parentKey: MIETE, flaeche: achtel },
        { zeilenKey: DRITTE, category: "privatentnahme", parentKey: ZWEITE, flaeche: achtel },
      ],
    );
    const privat = (i: number) => betraege[i]!.net + betraege[i]!.tax;
    // Zusammen 1.963 statt 1.964 Cent, und die erste Position trägt den Rest
    expect(privat(2) + privat(3)).toBe(1_963);
    expect([privat(2), privat(3)]).toEqual([982, 981]);
    // Betrieblich bleibt je Position der Rest der eingegebenen Zeile
    expect([betraege[0]!.net + betraege[2]!.net, betraege[1]!.net + betraege[3]!.net]).toEqual([1_015, 1_015]);
  });

  it("ohne Fläche bleiben die eingegebenen Beträge", () => {
    const { betraege, allocation: jeZeile } = flaechenBetraege(
      [{ taxRate: 1900 as const, net: 100_000, tax: 19_000 }],
      [{ zeilenKey: MIETE, category: "miete" }],
    );
    expect(betraege).toEqual([{ taxRate: 1900, net: 100_000, tax: 19_000 }]);
    expect(jeZeile).toEqual([null]);
  });

  it("die Entnahme trägt ihre Fläche in die Vorlage", () => {
    const gespeichert = vorlagenBetraege(
      [
        { taxRate: 1900 as const, net: 18_370, tax: 3_490 },
        { taxRate: 1900 as const, net: 81_630, tax: 15_510 },
      ],
      [
        { category: "miete", zeilenKey: MIETE },
        { category: "privatentnahme", zeilenKey: ENTNAHME, parentKey: MIETE, allocation },
      ],
    );
    expect(gespeichert.map((a) => a.allocation ?? null)).toEqual([null, allocation]);
    // Der Verweis bleibt nur, wenn er auf eine betriebliche Zeile desselben Satzes zeigt
    expect(gespeichert.map((a) => a.parentKey ?? null)).toEqual([null, MIETE]);
  });
});

const vorlageMiete = { nextDate: "2026-12-01", endDate: null, taxShown: true, kleinbetrag: false };

/*
 * Fläche in einer gespeicherten Vorlage (#2812): Gespeichert trägt die Position den betrieblichen Rest und die Entnahme den
 * privaten Teil, zusammen den ganzen Betrag. Lädt das Formular beide als eigene Zeilen und teilt beim Speichern erneut, schrumpft
 * die Vorlage bei jedem Öffnen: aus 1.000,00 € werden 183,70 €, daraus 33,75 €. Der Beleg führt beide beim Laden zu einer
 * Zeile zusammen (zeilenAusGespeichert) und spaltet erst beim Speichern; die Vorlage muss dasselbe tun.
 */
describe("Fläche in einer gespeicherten Vorlage laden und speichern (#2812)", () => {
  const MIETE = "cccccccc-3333-4333-8333-333333333333";
  const ENTNAHME = "dddddddd-4444-4444-8444-444444444444";
  const allocation = { kind: "area" as const, business: 14_770, total: 80_420 };
  const gespeichert: Gespeichert[] = [
    { taxRate: 1900, net: 18_370, tax: 3_490, category: "miete", description: "", key: MIETE },
    { taxRate: 1900, net: 81_630, tax: 15_510, category: "privatentnahme", description: "", key: ENTNAHME, parentKey: MIETE, allocation },
  ];

  /** Der Weg des Formulars: Zeilen laden (zeilenAusVorlage), Beträge lesen, Flächen teilen, speichern (formularBetraege) */
  function formularRunde(flaeche?: { business: string; total: string }) {
    const geladen = zeilenAusVorlage(gespeichert);
    const formular = geladen.map((a, i) => betragszeileAusVorlage(i + 1, a, true, nullNebenBetrag(geladen, i)));
    if (flaeche) formular[1] = { ...formular[1]!, flaeche };
    const betraege = formular.map((z) => ({
      taxRate: z.taxRate as VorlagenBetrag["taxRate"],
      net: parseEuro(z.net) ?? 0,
      tax: parseEuro(z.tax) ?? 0,
    }));
    return formularBetraege(betraege, formular);
  }

  it("unverändert gespeichert bleiben die Beträge: 183,70 € + 816,30 € ergeben wieder 1.000,00 €", () => {
    expect(formularRunde().map((a) => [a.net, a.tax])).toEqual([
      [18_370, 3_490],
      [81_630, 15_510],
    ]);
    expect(formularRunde().map((a) => a.parentKey ?? null)).toEqual([null, MIETE]);
    expect(formularRunde().map((a) => a.allocation ?? null)).toEqual([null, allocation]);
  });

  it("die Fläche geändert teilt den ganzen Betrag neu: 40 von 80 qm sind 50 % privat", () => {
    const breiter = formularRunde({ business: "40,00", total: "80,00" });
    expect(breiter.map((a) => [a.net, a.tax])).toEqual([
      [50_000, 9_500],
      [50_000, 9_500],
    ]);
    expect(dauerbelegProbleme({ ...vorlageMiete, amounts: breiter as DauerbelegBetrag[] })).toEqual([]);
  });

  it("behält KOST1 und KOST2 nach dem Öffnen und der Flächenteilung nur an der Aufwandsposition", () => {
    const kost1Id = "11111111-1111-4111-8111-111111111111";
    const kost2Id = "22222222-2222-4222-8222-222222222222";
    const mitKostenstellen = gespeichert.map((zeile, i) => (i === 0 ? { ...zeile, kost1Id, kost2Id } : zeile));
    const geladen = zeilenAusVorlage(mitKostenstellen);
    const formular = geladen.map((a, i) => betragszeileAusVorlage(i + 1, a, true, nullNebenBetrag(geladen, i)));
    const betraege = formular.map((z) => ({
      taxRate: z.taxRate as VorlagenBetrag["taxRate"],
      net: parseEuro(z.net) ?? 0,
      tax: parseEuro(z.tax) ?? 0,
    }));
    const wieder = formularBetraege(betraege, formular);
    expect(wieder[0]).toMatchObject({ net: 18_370, tax: 3_490, kost1Id, kost2Id });
    expect(wieder[1]).toMatchObject({ net: 81_630, tax: 15_510, parentKey: MIETE, allocation });
    expect(wieder[1]).not.toHaveProperty("kost1Id");
    expect(wieder[1]).not.toHaveProperty("kost2Id");
  });

  it("die Übersicht der Vorlagen zeigt als Brutto den ganzen Betrag je Termin, nicht zweimal", () => {
    // Listet die Übersicht (dauerbelege/index.tsx) die Zeilen der Vorlage auf, ergeben Rest und Entnahme zusammen die Miete
    expect(dauerbelegSummen(gespeichert as DauerbelegBetrag[])).toEqual({ net: 100_000, tax: 19_000, gross: 119_000 });
  });

  it("Satz der Position gewechselt: die Entnahme nach Fläche zieht mit und lässt sich speichern", () => {
    const geladen = zeilenAusVorlage(gespeichert);
    const formular = geladen.map((a, i) => betragszeileAusVorlage(i + 1, a, true, nullNebenBetrag(geladen, i)));
    // Wie updateAmount im Formular (aendereVorlagenZeile): Der Nutzer stellt die Position von 19 % auf 7 %
    const geaendert = aendereVorlagenZeile(formular, formular[0]!.key, { taxRate: 700 });
    const betraege = geaendert.map((z) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], net: parseEuro(z.net) ?? 0, tax: parseEuro(z.tax) ?? 0 }));
    const wieder = formularBetraege(betraege, geaendert);
    // Der Server nimmt den Stand an: Der Satz der Entnahme ist der ihrer Position, der Verweis bleibt
    expect(dauerbelegProbleme({ ...vorlageMiete, amounts: wieder as DauerbelegBetrag[] })).toEqual([]);
    // 1.000,00 € zu 7 % sind 70,00 € Vorsteuer; davon 81,63 % privat: 816,30 € und 57,14 €
    expect(wieder.map((a) => [a.taxRate, a.net, a.tax])).toEqual([
      [700, 18_370, 1_286],
      [700, 81_630, 5_714],
    ]);
    expect(wieder.map((a) => [a.parentKey ?? null, a.allocation ?? null])).toEqual([
      [null, null],
      [MIETE, allocation],
    ]);
  });
});

/*
 * Eine bestehende Entnahme bekommt die Fläche (#2812): Eine Vorlage aus #1975 trägt den Privatanteil als eigene Zeile nach
 * Prozent. „Privatanteil nach Fläche“ macht **sie** zur Zeile nach Fläche; eine zweite Entnahme daneben buchte der Beleg
 * doppelt (der Server lässt je Satz nur eine Entnahme zu, das Formular bot sie trotzdem an).
 */
describe("Entnahme nach Fläche ersetzt die Entnahme nach Prozent (#2812)", () => {
  const MIETE = "eeeeeeee-5555-4555-8555-555555555555";
  const ENTNAHME = "ffffffff-6666-4666-8666-666666666666";
  const position = { ...betragszeileAus(1, 1900, 3_000, 570, false, false), category: "miete", zeilenKey: MIETE };
  const anteil = { ...betragszeileAus(2, 1900, 1_000, 190, false, false), category: "privatentnahme", zeilenKey: ENTNAHME, parentKey: MIETE };
  const alsBetraege = (zeilen: readonly { taxRate: number; net: string; tax: string }[]) =>
    zeilen.map((z) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], net: parseEuro(z.net) ?? 0, tax: parseEuro(z.tax) ?? 0 }));

  it("macht die bestehende Entnahme zur Fläche und trägt ihre Beträge in die Position", () => {
    const zeilen = anteilMitFlaeche([position, anteil], 1, 99);
    // Keine dritte Zeile: die Entnahme bleibt eine, und die Position trägt jetzt den ganzen Betrag (30,00 € + 10,00 €)
    expect(zeilen).toHaveLength(2);
    expect(zeilen.map((z) => [z.key, z.category, z.net, z.tax])).toEqual([
      [1, "miete", "40,00", "7,60"],
      [2, "privatentnahme", "", ""],
    ]);
    expect(zeilen[1]!.flaeche).toEqual({ business: "", total: "" });
  });

  it("gespeichert steht die Entnahme einmal, die Fläche an ihr: 40 von 80 qm sind 50 % privat", () => {
    const zeilen = anteilMitFlaeche([position, anteil], 1, 99).map((z, i) => (i === 1 ? { ...z, flaeche: { business: "40,00", total: "80,00" } } : z));
    const gespeichert = formularBetraege(alsBetraege(zeilen), zeilen);
    expect(gespeichert.map((a) => [a.category, a.net, a.tax, a.parentKey ?? null])).toEqual([
      ["miete", 2_000, 380, null],
      ["privatentnahme", 2_000, 380, MIETE],
    ]);
    expect(dauerbelegProbleme({ ...vorlageMiete, amounts: gespeichert as DauerbelegBetrag[] })).toEqual([]);
  });

  it("ohne Entnahme darunter kommt eine leere Zeile dazu; steht die Fläche schon, bleibt alles", () => {
    const ohne = anteilMitFlaeche([position], 1, 99);
    expect(ohne.map((z) => [z.key, z.category])).toEqual([
      [1, "miete"],
      [99, "privatentnahme"],
    ]);
    const mitFlaeche = anteilMitFlaeche([position, anteil], 1, 99).map((z, i) => (i === 1 ? { ...z, flaeche: { business: "40,00", total: "80,00" } } : z));
    expect(anteilMitFlaeche(mitFlaeche, 1, 99)).toEqual(mitFlaeche);
  });
});

describe("Platzhalter am Feld (#355)", () => {
  it("eine Gruppe Zeitraum mit den Werten des nächsten Termins", () => {
    expect(dauerbelegPlatzhalter("2027-01-15")).toEqual([
      {
        label: "Zeitraum",
        items: [
          { key: "monat", label: "Monat", description: "z. B. November", value: "Januar" },
          { key: "jahr", label: "Jahr", description: "z. B. 2026", value: "2027" },
          { key: "quartal", label: "Quartal", description: "z. B. Q4", value: "Q1" },
          { key: "zeitraum", label: "Zeitraum", description: "Monat des Termins, z. B. November 2026", value: "Januar 2027" },
        ],
      },
    ]);
  });

  it("ohne gültigen Termin nur die Namen", () => {
    for (const termin of ["", "15.01.2027", "2027-13-45", "2027-02-29"]) {
      expect(dauerbelegPlatzhalter(termin)[0]!.items.map((item) => [item.key, item.value])).toEqual([
        ["monat", undefined],
        ["jahr", undefined],
        ["quartal", undefined],
        ["zeitraum", undefined],
      ]);
    }
  });
});

describe("naechsteTermine: die Termine in der Seitenspalte (#355, #3390)", () => {
  const v = { nextDate: "2027-01-31", recurrence: "P1M" as const, endDate: "", anchorDay: 31 };

  it("zählt ab dem Tag des Termins weiter, der 31. am Monatsende", () => {
    expect(naechsteTermine({ ...v, anchorDay: "31" }, 3)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  });

  it("rechnet mit dem Ankertag aus dem Feld: Anker 31 bei Termin 28.02. zeigt den 31.03.", () => {
    expect(naechsteTermine({ ...v, nextDate: "2027-02-28" }, 2)).toEqual(["2027-02-28", "2027-03-31"]);
  });

  it("Anker 18 bei erstem Termin 20.10. ergibt den 18.11. und 18.12.", () => {
    expect(naechsteTermine({ nextDate: "2026-10-20", recurrence: "P1M", endDate: "", anchorDay: "18" }, 3)).toEqual(["2026-10-20", "2026-11-18", "2026-12-18"]);
  });

  it("ohne gültigen Anker zählt der Tag des Termins", () => {
    for (const anchorDay of ["", "0", "32", "18,5"]) {
      expect(naechsteTermine({ nextDate: "2027-02-27", recurrence: "P1M", endDate: "", anchorDay }, 2)).toEqual(["2027-02-27", "2027-03-27"]);
    }
  });

  it("endet mit dem Enddatum und zeigt bei ungültigem Datum nichts", () => {
    expect(naechsteTermine({ ...v, endDate: "2027-02-28" }, 3)).toEqual(["2027-01-31", "2027-02-28"]);
    expect(naechsteTermine({ ...v, nextDate: "2027-13-01" }, 3)).toEqual([]);
  });
});

describe("Ankertag aus dem Feld und beim Terminwechsel (#3390)", () => {
  it("gültige Anker 1 bis 31 gelten, alles andere fällt auf den Tag des Termins zurück", () => {
    expect(ankertagAus(18, "2026-10-20")).toBe(18);
    expect(ankertagAus("31", "2026-10-20")).toBe(31);
    expect(ankertagAus(" 18 ", "2026-10-20")).toBe(18);
    expect(ankertagAus("0", "2026-10-20")).toBe(20);
    expect(ankertagAus("32", "2026-10-20")).toBe(20);
    expect(ankertagAus("", "2026-10-20")).toBe(20);
  });

  it("ein unberührter Anker folgt dem neuen Termin, ein von Hand gesetzter bleibt", () => {
    expect(ankerMitTermin("01", "2026-10-20", false)).toBe("20");
    // Gespeicherter Anker 31 bei Termin 28.02. folgt dem neuen Termin, solange niemand ihn angefasst hat
    expect(ankerMitTermin("31", "2027-03-15", false)).toBe("15");
    expect(ankerMitTermin("18", "2026-10-20", true)).toBe("18");
  });

  it("ein geleerter Termin lässt den Anker stehen", () => {
    expect(ankerMitTermin("18", "", false)).toBe("18");
  });
});

describe("neuePosition: was „Position hinzufügen“ anlegt (#2274, #355)", () => {
  const SAETZE = [1900, 700, 0] as const;

  it("übernimmt die Kategorie der letzten Position mit ihrem ersten freien Satz", () => {
    expect(neuePosition([{ taxRate: 1900, category: "miete" }], SAETZE)).toEqual({ taxRate: 700, category: "miete" });
  });

  it("eine Entnahme als letzte Position gibt ihre Kategorie nicht weiter", () => {
    const zeilen = [
      { taxRate: 1900, category: "telefon" },
      { taxRate: 1900, category: "privatentnahme" },
    ];
    expect(neuePosition(zeilen, SAETZE)).toEqual({ taxRate: 700, category: "telefon" });
  });

  it("ist jeder Satz der Kategorie vergeben, kommt sie ohne Kategorie", () => {
    const zeilen = SAETZE.map((taxRate) => ({ taxRate, category: "miete" }));
    expect(neuePosition(zeilen, SAETZE)).toEqual({ taxRate: 1900, category: null });
    expect(neuePosition([{ taxRate: 1900, category: "privatentnahme" }], SAETZE)).toEqual({ taxRate: 1900, category: null });
  });
});

describe("Kategorien einer Vorlage in der Liste (#355)", () => {
  it("je Kategorie einmal, ohne Privatentnahme, mit Bezeichnung", () => {
    const label = new Map([
      ["telefon", "Telefon (4920)"],
      ["internet", "Internet (4925)"],
    ]);
    const zeilen = [{ category: "telefon" }, { category: "privatentnahme" }, { category: "telefon" }, { category: "internet" }];
    expect(kategorienDerVorlage(zeilen, label)).toBe("Telefon (4920), Internet (4925)");
  });
});

describe("ohneSteuerausweis: „Nicht ausgewiesen“ stellt jede Position auf 0 % (#355)", () => {
  it("der Betrag bleibt, die Steuer fällt weg, auch aus einem eingegebenen Brutto", () => {
    const netto = { ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" };
    const brutto = { ...betragszeileAus(2, 700, 11_121, 779, false, false), category: "telefon", basis: "net" as const };
    const ohne = ohneSteuerausweis([netto, brutto]);
    expect(ohne.map((z) => [z.taxRate, z.net, z.tax])).toEqual([
      [0, "100,00", "0,00"],
      [0, "111,21", "0,00"],
    ]);
  });
});

describe("ohneSteuerausweisBeimLaden: eine ältere Vorlage bleibt speicherbar (#355)", () => {
  // Gefunden im Codex-Review: Zwei Mietpositionen zu 19 % und 7 % ohne Steuerbetrag waren gültig, beide auf 0 % gesetzt
  // stünde derselbe Satz zweimal in der Kategorie, und selbst eine neue Bezeichnung ließe sich nicht mehr speichern
  const miete19 = { ...betragszeileAus(1, 1900, 50_000, 0, false, true), category: "miete" };
  const miete7 = { ...betragszeileAus(2, 700, 20_000, 0, false, true), category: "miete" };
  const telefon = { ...betragszeileAus(3, 1900, 3_000, 0, false, true), category: "telefon" };

  it("lässt die Sätze stehen, wenn 0 % eine Kategorie doppelt belegte", () => {
    const geladen = ohneSteuerausweisBeimLaden([miete19, miete7]);
    expect(geladen.map((z) => z.taxRate)).toEqual([1900, 700]);
    expect(geladen.every((_, i) => !satzSchonDarueber(geladen, i))).toBe(true);
  });

  it("stellt sonst alle Positionen auf 0 %", () => {
    expect(ohneSteuerausweisBeimLaden([miete19, telefon]).map((z) => z.taxRate)).toEqual([0, 0]);
  });
});

describe("steuerausweisZurueck: „Nicht ausgewiesen“ hin und zurück ändert nichts (#1100, #355)", () => {
  // Gefunden im tdd-review: Ein Fehlklick auf „Nicht ausgewiesen“ machte aus 45,00 € brutto zu 19 % 45,01 € und aus 7 % 19 %
  const brutto = aendereBetragszeile({ ...betragszeileAus(1, 1900, 0, 0, true, false), category: "miete" }, { gross: "45,00" }, false);
  const sieben = { ...betragszeileAus(2, 700, 1_000, 70, false, false), category: "telefon" };

  it("stellt Satz, Steuer und Brutto wieder her, die unter „keine“ niemand angefasst hat", () => {
    const vorher = [brutto, sieben];
    const ohne = ohneSteuerausweis(steuerausweisUmschalten(vorher, false));
    const zurueck = steuerausweisZurueck(steuerausweisUmschalten(ohne, true), { vorher, ohne });
    expect(zurueck.map((z) => [z.taxRate, z.net, z.tax, z.gross])).toEqual([
      [1900, "37,82", "7,18", "45,00"],
      [700, "10,00", "0,70", "10,70"],
    ]);
  });

  it("lässt eine Position, deren Betrag unter „keine“ geändert wurde, wie sie umgeschaltet ist", () => {
    const vorher = [brutto, sieben];
    const ohne = ohneSteuerausweis(steuerausweisUmschalten(vorher, false));
    const geaendert = ohne.map((z) => (z.key === 2 ? aendereBetragszeile(z, { net: "20,00" }, false) : z));
    const zurueck = steuerausweisZurueck(steuerausweisUmschalten(geaendert, true), { vorher, ohne });
    expect(zurueck.map((z) => [z.taxRate, z.net])).toEqual([
      [1900, "37,82"],
      [1900, "20,00"],
    ]);
  });
});

describe("satzSchonDarueber: eine Entnahme zählt bei ihrer Position (#355)", () => {
  // Miete und Arbeitszimmer je mit Entnahme nach Fläche, ohne Steuerausweis alle zu 0 %: Die Entnahmen stehen ausgeblendet
  // unter ihrer Position; ein Fehler an ihnen sperrte das Speichern, ohne dass man ihn sieht
  const zeile = (key: number, category: string, zeilenKey: string, parentKey?: string) => ({
    ...betragszeileAus(key, 0, 1_000, 0, false, false),
    category,
    zeilenKey,
    ...(parentKey ? { parentKey } : {}),
  });
  const zeilen = [zeile(1, "miete", "a"), zeile(2, "privatentnahme", "b", "a"), zeile(3, "arbeitszimmer", "c"), zeile(4, "privatentnahme", "d", "c")];

  it("zwei Entnahmen an verschiedenen Positionen stoßen sich nicht", () => {
    expect(zeilen.map((_, i) => satzSchonDarueber(zeilen, i))).toEqual([false, false, false, false]);
  });

  it("eine ältere Vorlage so lässt sich auf 0 % stellen", () => {
    const mitSatz = zeilen.map((z) => ({ ...z, taxRate: z.key <= 2 ? (1900 as const) : (700 as const) }));
    expect(ohneSteuerausweisBeimLaden(mitSatz).map((z) => z.taxRate)).toEqual([0, 0, 0, 0]);
  });

  it("die Entnahme einer Position kann den Satz wählen, den die Entnahme einer anderen schon hat (tdd-review)", () => {
    // Miete mit Entnahme zu 19 %, Arbeitszimmer mit Entnahme zu 7 %: Geht das Arbeitszimmer auf 19 %, folgt seine Entnahme
    const saetze = [
      { ...zeile(1, "miete", "a"), taxRate: 1900 as const },
      { ...zeile(2, "privatentnahme", "b", "a"), taxRate: 1900 as const },
      { ...zeile(3, "arbeitszimmer", "c"), taxRate: 1900 as const },
      { ...zeile(4, "privatentnahme", "d", "c"), taxRate: 700 as const },
    ];
    expect(satzVergeben(saetze, 1900, "privatentnahme", 3)).toBe(false);
    // Eine Entnahme ohne Verweis zählt wie bisher beim Satz je Kategorie
    expect(satzVergeben([{ taxRate: 1900, category: "privatentnahme" }], 1900, "privatentnahme")).toBe(true);
  });

  it("zwei Positionen derselben Kategorie zum selben Satz bleiben doppelt, die zweite meldet es", () => {
    const doppelt = [zeile(1, "miete", "a"), zeile(2, "miete", "b")];
    expect(doppelt.map((_, i) => satzSchonDarueber(doppelt, i))).toEqual([false, true]);
  });
});

describe("steuerausweisZurueck: die Entnahme folgt dem Satz ihrer Position (#355, Review Thomas)", () => {
  it("behält die Fläche an der steuerfreien Miete beim Wechsel zurück zum Steuerausweis", () => {
    const miete = "cccccccc-3333-4333-8333-333333333333";
    const vorher = [
      { ...betragszeileAus(1, 0, 100_000, 0, false, false), category: "miete", zeilenKey: miete },
      { ...betragszeileAus(2, 1900, 10_000, 1_900, false, false), category: "internet" },
    ];
    const ohne = ohneSteuerausweis(steuerausweisUmschalten(vorher, false));
    const mitAnteil = anteilMitFlaeche(ohne, 1, 3);
    const geaendert = aendereVorlagenZeile(mitAnteil, 3, { flaeche: { business: "40", total: "80" } });
    const zurueck = steuerausweisZurueck(steuerausweisUmschalten(geaendert, true), { vorher, ohne });
    const betraege = zurueck.map((z) => ({ taxRate: z.taxRate as VorlagenBetrag["taxRate"], net: parseEuro(z.net) ?? 0, tax: parseEuro(z.tax) ?? 0 }));
    const gespeichert = formularBetraege(betraege, zurueck);
    expect(gespeichert[1]).toMatchObject({
      category: "privatentnahme",
      parentKey: miete,
      taxRate: 0,
      net: 50_000,
      tax: 0,
      allocation: { kind: "area", business: 40_000, total: 80_000 },
    });
  });
});

describe("Zurück zur Kleinbetragsrechnung nach geändertem Betrag (#355)", () => {
  const vorher = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete", basis: "gross" as const }];
  const ohne = ohneSteuerausweis(steuerausweisUmschalten(vorher, false));
  const gemerkt = { von: "kleinbetrag" as const, vorher, ohne };
  function zurueck(net: string) {
    const geaendert = aendereVorlagenZeile(ohne, 1, { net });
    return steuerausweisZurueck(steuerausweisUmschalten(geaendert, true), gemerkt)[0]!;
  }

  it("übernimmt den neuen Betrag als Endbetrag, die Steuer ist darin enthalten", () => {
    expect(zurueck("59,50")).toMatchObject({ gross: "59,50", net: "50,00", tax: "9,50", basis: "gross" });
  });

  it("setzt für einen vertippten Betrag keinen alten Wert ein", () => {
    expect(zurueck("59,501").gross).toBe("59,501");
  });
});

/* Vertragsbeginn („gilt ab“) an der Vorlage (#3274) */

describe("Vertragszeitraum einer Vorlage (#3274)", () => {
  it("beide Grenzen: gilt ab … bis …", () => {
    expect(zeitraumText("2026-03-01", "2026-12-31")).toBe("gilt ab 01.03.2026 bis 31.12.2026");
  });

  it("nur Beginn: gilt ab …", () => {
    expect(zeitraumText("2026-03-01", null)).toBe("gilt ab 01.03.2026");
  });

  it("nur Ende: bis …", () => {
    expect(zeitraumText(null, "2026-12-31")).toBe("bis 31.12.2026");
  });

  it("keine Grenze: nichts anzuzeigen", () => {
    expect(zeitraumText(null, null)).toBe("");
  });
});

describe("Beim Anlegen zieht der Vertragsbeginn mit dem ersten Termin (#3274)", () => {
  it("der unveränderte Beginn folgt dem neuen Termin", () => {
    expect(startMitTermin("2026-09-01", "2026-09-01", "2026-10-01")).toBe("2026-10-01");
  });

  it("ein geänderter Beginn bleibt stehen", () => {
    expect(startMitTermin("2026-03-01", "2026-09-01", "2026-10-01")).toBe("2026-03-01");
  });

  it("ein geleertes Feld wird nicht wieder gefüllt", () => {
    expect(startMitTermin("", "2026-09-01", "2026-10-01")).toBe("");
    expect(startMitTermin("", "", "2026-10-01")).toBe("");
  });
});
