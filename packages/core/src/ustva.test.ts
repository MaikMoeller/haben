import { describe, expect, it } from "vitest";
import { computeUstva, gemeldeteKennzahlen, kz83LautProtokollPasst, kz83Rundung, kz83WieGebucht } from "./ustva.ts";

describe("computeUstva", () => {
  it("rechnet Kz 83 aus 81, 86 und 66", () => {
    expect(computeUstva({ kz81: 290_000, kz86: 0, kz66: 17_355 })).toEqual({
      kz81: 290_000,
      tax81: 55_100,
      kz86: 0,
      tax86: 0,
      kz87: 0,
      kz21: 0,
      kz45: 0,
      kz60: 0,
      kz48: 0,
      kz66: 17_355,
      kz46: 0,
      kz47: 0,
      kz84: 0,
      kz85: 0,
      kz67: 0,
      kz41: 0,
      kz43: 0,
      kz89: 0,
      tax89: 0,
      kz93: 0,
      tax93: 0,
      kz61: 0,
      kz62: 0,
      kz50: 0,
      kz39: 0,
      kz64: 0,
      kz83: 37_745,
    });
  });

  it("zieht die Sondervorauszahlung ab (Kz 39, § 48 Abs. 4 UStDV)", () => {
    expect(computeUstva({ kz81: 290_000, kz86: 0, kz66: 17_355, kz39: 40_000 })).toMatchObject({ kz39: 40_000, kz83: -2_255 });
  });

  it("schneidet Cent der Bemessungsgrundlagen ab", () => {
    const result = computeUstva({ kz81: 290_099, kz86: 10_050, kz66: 0 });
    expect(result.kz81).toBe(290_000);
    expect(result.kz86).toBe(10_000);
    expect(result.tax86).toBe(700);
  });

  it("Umsätze ohne Steuer zählen nicht in Kz 83, Gutschriften dürfen negativ sein", () => {
    const result = computeUstva({ kz81: -10_000, kz86: 0, kz21: 500_050, kz45: 120_000, kz48: -3_000, kz66: 0 });
    expect(result).toMatchObject({ kz81: -10_000, tax81: -1_900, kz21: 500_000, kz45: 120_000, kz48: -3_000, kz83: -1_900 });
  });

  // § 12 Abs. 3 UStG (#3407): Bemessungsgrundlage in vollen Euro, ohne Steuer
  it("Umsätze zu 0 % (Kz 87) in vollen Euro, ohne Wirkung auf Kz 83; fehlt die Kennzahl, ist sie 0", () => {
    expect(computeUstva({ kz81: 10_000, kz86: 0, kz87: 1_450_099, kz66: 0 })).toMatchObject({ kz87: 1_450_000, kz83: 1_900 });
    expect(computeUstva({ kz81: 0, kz86: 0, kz87: -20_050, kz66: 0 }).kz87).toBe(-20_000);
    expect(computeUstva({ kz81: 0, kz86: 0, kz66: 0 }).kz87).toBe(0);
  });

  it("Erstattung ergibt negatives Kz 83", () => {
    expect(computeUstva({ kz81: 0, kz86: 0, kz66: 12_000 }).kz83).toBe(-12_000);
  });

  it("§ 13b: Steuer aus Kz 47/85 zählt, Vorsteuer Kz 67 zieht sie wieder ab", () => {
    const result = computeUstva({ kz81: 0, kz86: 0, kz66: 0, kz46: 10_050, kz47: 1_910, kz84: 20_000, kz85: 3_800, kz67: 5_710 });
    expect(result).toMatchObject({ kz46: 10_000, kz47: 1_910, kz84: 20_000, kz85: 3_800, kz67: 5_710, kz83: 0 });
    // Ohne Vorsteuerabzug (Kleinunternehmer) bleibt die Steuer als Zahllast
    expect(computeUstva({ kz81: 0, kz86: 0, kz66: 0, kz46: 10_000, kz47: 1_900 }).kz83).toBe(1_900);
  });
});

// #3144: Kz 64 rechnet Haben nicht, sie kommt nur von Hand. Zurückzuzahlende Beträge stehen mit Minuszeichen
// (Anleitung zur Umsatzsteuer-Voranmeldung 2026, Zeile 44)
describe("Berichtigung des Vorsteuerabzugs nach § 15a UStG (Kz 64)", () => {
  it("nachträglich abziehbar (positiv) mindert Kz 83 wie Vorsteuer, centgenau", () => {
    expect(computeUstva({ kz81: 100_000, kz86: 0, kz66: 1_900, kz64: 152_037 })).toMatchObject({ kz64: 152_037, kz83: 19_000 - 1_900 - 152_037 });
  });

  it("zurückzuzahlen (negativ) erhöht Kz 83", () => {
    expect(computeUstva({ kz81: 100_000, kz86: 0, kz66: 1_900, kz64: -50_001 })).toMatchObject({ kz64: -50_001, kz83: 19_000 - 1_900 + 50_001 });
  });

  it("leer an Anmeldungen von vor #3144 zählt wie 0", () => {
    expect(computeUstva({ kz81: 100_000, kz86: 0, kz66: 1_900, kz64: null })).toMatchObject({ kz64: 0, kz83: 17_100 });
    expect(gemeldeteKennzahlen({ kz81: 100_000, kz86: 0, kz66: 1_900, kz64: null, kz83: 17_100 }).kz64).toBe(0);
  });

  it("Kz 83 aus der gebuchten Steuer zieht Kz 64 genauso ab", () => {
    expect(kz83WieGebucht({ kz81: 100_000, kz86: 0, tax81: 19_000, tax86: 0, kz66: 1_900, kz64: 10_000 })).toBe(7_100);
  });
});

describe("Einfuhrumsatzsteuer", () => {
  it("Kz 62 mindert Kz 83 wie Vorsteuer, in Cent", () => {
    expect(computeUstva({ kz81: 100_000, kz86: 0, kz66: 1_900, kz62: 38_015 })).toMatchObject({ kz62: 38_015, kz83: 19_000 - 1_900 - 38_015 });
  });
});

// #2646: DATEV meldet in Kz 83 (an Übermittlungsprotokollen beobachtet) die gebuchte Steuer, Haben rechnet sie aus der
// Bemessungsgrundlage in vollen Euro. Der Vermerk nimmt genau einen der beiden Werte an, keine Spanne dazwischen.
describe("Kz 83 laut Übermittlungsprotokoll", () => {
  const anmeldung = { kz81: 100_000, kz86: 0, kz66: 0, kz83: 19_000 };
  // 1.000,90 € netto zu 19 %: gebucht 190,17 €, aus 1.000 € Bemessungsgrundlage 190,00 €
  const wieGebucht = 19_017;

  it("Kz 83 aus der gebuchten Steuer: Steuer wie gebucht, Vorsteuer und Abzüge wie in Kz 83", () => {
    expect(kz83WieGebucht({ kz81: 100_090, tax81: 19_017, kz86: 0, tax86: 0, kz66: 0 })).toBe(19_017);
    // Erstattung: 190,17 € Umsatzsteuer, 380,00 € Vorsteuer
    expect(kz83WieGebucht({ kz81: 100_090, tax81: 19_017, kz86: 0, tax86: 0, kz66: 38_000 })).toBe(-18_983);
    // Alle Summanden: 7 %, Erwerb, § 13b, Einfuhr, Sondervorauszahlung
    expect(
      kz83WieGebucht({
        kz81: 0,
        tax81: 1_001,
        kz86: 0,
        tax86: 702,
        tax89: 1_903,
        tax93: 704,
        kz47: 505,
        kz85: 606,
        kz66: 101,
        kz67: 202,
        kz61: 303,
        kz62: 404,
        kz39: 1_000,
      }),
    ).toBe(1_001 + 702 + 1_903 + 704 + 505 + 606 - 101 - 202 - 303 - 404 - 1_000);
  });

  it("nimmt bei einer berechneten Anmeldung genau Kz 83 von Haben oder genau Kz 83 aus der gebuchten Steuer an", () => {
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "berechnet" }, 19_000, wieGebucht)).toBe(true);
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "berechnet" }, 19_017, wieGebucht)).toBe(true);
    // Abweichungen unter 1,00 €, die keinem der beiden Werte entsprechen, etwa ein Tippfehler beim Abtippen
    for (const lautProtokoll of [19_005, 19_016, 19_018, 18_983, 19_099]) {
      expect(kz83LautProtokollPasst({ ...anmeldung, source: "berechnet" }, lautProtokoll, wieGebucht)).toBe(false);
    }
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "berechnet" }, 24_000, wieGebucht)).toBe(false);
    // Weicht die gebuchte Steuer um mehr als 1,00 € ab (viele Buchungen), gilt sie trotzdem
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "berechnet" }, 19_150, 19_150)).toBe(true);
  });

  it("Werte von Hand müssen Kz 83 genau treffen", () => {
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "manuell" }, 19_000, wieGebucht)).toBe(true);
    expect(kz83LautProtokollPasst({ ...anmeldung, source: "manuell" }, 19_017, wieGebucht)).toBe(false);
  });

  it("Rundung und gemeldete Kennzahlen einer vermerkten Anmeldung: Kz 83 wie gespeichert, die übrigen wie gerechnet", () => {
    // Gegen die beim Vermerk gerechnete Kz 83, nicht gegen die heutige Rechnung
    expect(kz83Rundung({ kz83: 19_017, computed: { kz83: 19_000 } })).toBe(17);
    expect(kz83Rundung({ kz83: -18_983, computed: { kz83: -19_000 } })).toBe(17);
    expect(kz83Rundung({ kz83: 24_000, computed: { kz83: 24_000 } })).toBe(0);
    expect(kz83Rundung({ kz83: 19_017, computed: null })).toBe(0);
    // Bemessungsgrundlage in vollen Euro und die Steuer daraus wie gerechnet, nur Kz 83 wie gespeichert
    expect(gemeldeteKennzahlen({ kz81: 100_090, kz86: 0, kz66: 0, kz83: 19_017 })).toMatchObject({ kz81: 100_000, tax81: 19_000, kz66: 0, kz83: 19_017 });
  });
});

// #1267: Anleitung zur UStVA 2026, Kz 50; im ERiC-Schema 2026 GanzzahlNichtNeg (UStVA-2026.xsd)
describe("Minderung der Bemessungsgrundlage bei Uneinbringlichkeit (Kz 50)", () => {
  it("in vollen Euro, ohne Wirkung auf Kz 83", () => {
    expect(computeUstva({ kz81: -100_000, kz86: 0, kz66: 0, kz50: 100_099 })).toMatchObject({ kz50: 100_000, kz83: -19_000 });
  });

  it("nie negativ: Überwiegt die Aufhebung eines Forderungsausfalls aus einem früheren Zeitraum, bleibt Kz 50 leer", () => {
    expect(computeUstva({ kz81: 100_000, kz86: 0, kz66: 0, kz50: -100_000 })).toMatchObject({ kz50: 0 });
  });
});
