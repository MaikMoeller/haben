import { describe, expect, it } from "vitest";
import { ASSET_ACCOUNTS } from "./afa.ts";
import { anteilOhneNachbuchung, nachbuchungGegenVortrag, verrechneNachbuchungen, vorgetrageneRechnung, vortragOhneRechnung } from "./euer-vortrag.ts";
import { ACCOUNTS } from "./posting.ts";

const nichts = { brutto: 0, netto: 0, steuerfrei: 0 };

const soll = (account: string, debit: number) => ({ account, debit, credit: 0 });
const haben = (account: string, credit: number) => ({ account, debit: 0, credit });

describe.each([
  ["SKR03", "1760", "1767", { buchverlust: "8801", ohneZeile: "8410", vermietung: "2752" }],
  ["SKR04", "3810", "3817", { buchverlust: "6885", ohneZeile: "4410", vermietung: "4862" }],
] as const)("Vorgetragene Rechnung %s", (kr, nichtFaellig, euUst, erloes) => {
  const a = ACCOUNTS[kr];

  it.each([
    ["19 %", 1900, 10_000, 1_900],
    ["7 %", 700, 10_000, 700],
    // 33,35 € zu 7 % sind 2,3345 €: Je nach Rundung der Positionen weist die Rechnung einen Cent mehr oder weniger aus
    ["7 %, einen Cent aufgerundet", 700, 3_335, 234],
    ["7 %, einen Cent abgerundet", 700, 3_335, 232],
  ] as const)("Steuer zu %s: 9000 steht für den Erlös", (_, satz, netto, steuer) => {
    expect(vorgetrageneRechnung(kr, [soll(a.forderungen, netto + steuer), haben("9000", netto), haben(nichtFaellig, steuer)])).toEqual([
      haben(a.erloese[satz], netto),
      haben(nichtFaellig, steuer),
    ]);
  });

  it("Eine vorgetragene Gutschrift ergibt dieselben Konten im Soll", () => {
    expect(vorgetrageneRechnung(kr, [soll("9000", 10_000), soll(nichtFaellig, 1_900), haben(a.forderungen, 11_900)])).toEqual([
      soll(a.erloese[1900], 10_000),
      soll(nichtFaellig, 1_900),
    ]);
  });

  it("Debitor brutto an 9008 und die Steuer an 9000 ergeben zusammen das Netto", () => {
    const zeilen = vorgetrageneRechnung(kr, [soll("10001", 11_900), haben("9008", 11_900), soll("9000", 1_900), haben(nichtFaellig, 1_900)]);
    expect(zeilen).toEqual([haben(a.erloese[1900], 11_900), soll(a.erloese[1900], 1_900), haben(nichtFaellig, 1_900)]);
  });

  it("Ein durchlaufender Posten bleibt eine eigene Zeile, wie in der ursprünglichen Buchung", () => {
    const auslage = haben(a.verrechnung, 5_000);
    expect(vorgetrageneRechnung(kr, [soll(a.forderungen, 16_900), haben("9000", 10_000), haben(nichtFaellig, 1_900), auslage])).toEqual([
      haben(a.erloese[1900], 10_000),
      haben(nichtFaellig, 1_900),
      auslage,
    ]);
  });

  it.each([
    ["Brutto ohne Steuer, auch bei Kleinunternehmern", [soll(a.forderungen, 11_900), haben("9000", 11_900)]],
    ["Debitor brutto an 9008", [soll("10001", 11_900), haben("9008", 11_900)]],
    ["19 % und steuerfrei gemischt", [soll(a.forderungen, 11_900), haben("9000", 10_950), haben(nichtFaellig, 950)]],
    ["Zwei Cent neben dem Satz", [soll(a.forderungen, 11_902), haben("9000", 10_000), haben(nichtFaellig, 1_902)]],
    // Netto und Steuer passen zueinander, aber nicht zur ganzen Forderung
    ["Weiteres Bestandskonto in der Buchung", [soll(a.forderungen, 23_800), haben(a.bank, 11_900), haben("9000", 10_000), haben(nichtFaellig, 1_900)]],
    ["Steuer eines anderen EU-Landes", [soll(a.forderungen, 11_900), haben("9000", 10_000), haben(euUst, 1_900)]],
  ])("%s: Die Rechnung ergibt sich nicht, der Hinweis nennt die Einnahme", (_, zeilen) => {
    expect(vorgetrageneRechnung(kr, zeilen)).toBeNull();
    expect(vortragOhneRechnung(kr, "2026-01-01", zeilen)).toEqual({
      text: "Im Saldenvortrag vom 01.01.2026 steht mindestens eine Forderung ohne Umsatzsteuer, die mit 19 % oder 7 % zum ganzen Betrag passt. Ihre Zahlung zählt nicht als Einnahme. Kläre den Betrag mit deiner Steuerberatung.",
      zeile: "einnahmenSteuerpflichtig",
    });
  });

  it.each([
    ["brutto", [soll("9000", 11_900), haben(a.verbindlichkeiten, 11_900)]],
    ["mit Vorsteuer, Kreditor", [soll("9000", 10_000), soll(a.vorsteuer[1900], 1_900), haben("70001", 11_900)]],
  ])("Verbindlichkeit %s: Der Aufwand ergibt sich nicht, der Hinweis nennt die Ausgabe", (_, zeilen) => {
    expect(vorgetrageneRechnung(kr, zeilen)).toBeNull();
    expect(vortragOhneRechnung(kr, "2026-01-01", zeilen)).toEqual({
      text: "Zahlungen auf Verbindlichkeiten aus dem Saldenvortrag vom 01.01.2026 zählen nicht als Ausgabe: Er nennt den Aufwand nicht. Kläre die Beträge mit deiner Steuerberatung.",
      zeile: "vorsteuer",
    });
  });

  it.each([
    ["Verkauf einer Anlage", ASSET_ACCOUNTS[kr].verkauf.ust19],
    ["Verkauf einer Anlage mit Buchverlust", erloes.buchverlust],
    ["Erlös als Kleinunternehmer", a.erloeseSonder.kleinunternehmer],
    // Diese beiden haben keine eigene Zeile der EÜR und zählen nur bei GmbH und UG
    ["Erlös zu 19 % auf dem Konto der Kanzlei", erloes.ohneZeile],
    ["Vermietung zu 19 %", erloes.vermietung],
  ])("%s gegen den Saldenvortrag ist auch ein nachgebuchter Erlös", (_, konto) => {
    expect(nachbuchungGegenVortrag(kr, [soll("9000", 11_900), haben(konto, 10_000), haben(a.ust[1900], 1_900)])).toEqual({ ...nichts, brutto: 11_900 });
    expect(nachbuchungGegenVortrag(kr, [haben("9000", 11_900), soll(konto, 10_000), soll(a.ust[1900], 1_900)])).toEqual({ ...nichts, brutto: -11_900 });
  });

  it("Erlös mit Umbuchung der Steuer in derselben Buchung: Nachgebucht ist nur der Erlös", () => {
    const zeilen = [soll("9000", 10_000), haben(a.erloese[1900], 10_000), soll(nichtFaellig, 1_900), haben(a.ust[1900], 1_900)];
    expect(nachbuchungGegenVortrag(kr, zeilen)).toEqual({ ...nichts, netto: 10_000 });
  });

  it.each([
    ["Verkauf über die Bank", [soll(a.bank, 11_900), haben(a.erloese[1900], 10_000), haben(a.ust[1900], 1_900)]],
    ["Vortrag der Rechnung", [soll(a.forderungen, 11_900), haben("9000", 10_000), haben(nichtFaellig, 1_900)]],
    ["Vortrag der Umsatzsteuer", [soll("9000", 1_900), haben(nichtFaellig, 1_900)]],
    // Zählt selbst erst mit der Zahlung
    ["Rechnung mit einem Teil gegen 9000", [soll(a.forderungen, 11_900), haben("9000", 5_000), haben(a.erloese[1900], 5_000), haben(nichtFaellig, 1_900)]],
  ])("%s ist keine Nachbuchung", (_, zeilen) => {
    expect(nachbuchungGegenVortrag(kr, zeilen)).toEqual(nichts);
  });

  it("Steuerfreier Erlös steht für sich: Eine Rechnung, deren Vortrag Umsatzsteuer nennt, kann es nicht sein", () => {
    const zeilen = [soll("9000", 21_900), haben(a.erloeseSonder.steuerfrei, 10_000), haben(a.erloese[1900], 10_000), haben(a.ust[1900], 1_900)];
    expect(nachbuchungGegenVortrag(kr, zeilen)).toEqual({ brutto: 11_900, netto: 0, steuerfrei: 10_000 });
  });

  it.each([
    ["nichts nachgebucht", { erloes: 10_000, steuer: 1_900 }, [-10_000, -1_900, -500]],
    ["Erlös nachgebucht", { erloes: 0, steuer: 1_900 }, [0, -1_900, -500]],
    ["zum Teil nachgebucht", { erloes: 6_000, steuer: 1_140 }, [-6_000, -1_140, -500]],
  ])("Anteil einer Zahlung ohne das, was schon nachgebucht ist: %s", (_, rest, anteil) => {
    const zeilen = [haben(a.erloese[1900], 10_000), haben(nichtFaellig, 1_900), haben(a.verrechnung, 500)];
    expect(anteilOhneNachbuchung(kr, zeilen, [-10_000, -1_900, -500], { ...rest, unbekannt: 0 })).toEqual(anteil);
  });
});

describe("Nachbuchungen mit vorgetragenen Rechnungen verrechnen", () => {
  const erkannt = (erloes: number, steuer: number) => ({ erloes, steuer, unbekannt: 0 });
  const unbekannt = (betrag: number) => ({ erloes: 0, steuer: 0, unbekannt: betrag });
  const [brutto, netto, steuerfrei] = (["brutto", "netto", "steuerfrei"] as const).map((art) => (betrag: number) => ({ ...nichts, [art]: betrag }));

  it.each([
    ["nichts nachgebucht", [], [erkannt(10_000, 1_900)], [erkannt(10_000, 1_900)], nichts],
    ["Erlös: Die Steuer zählt weiter mit der Zahlung", [netto!(10_000)], [erkannt(10_000, 1_900)], [erkannt(0, 1_900)], nichts],
    ["Erlös und Steuer", [brutto!(11_900)], [erkannt(10_000, 1_900)], [erkannt(0, 0)], nichts],
    ["zum Teil, samt Steuer", [brutto!(4_760)], [erkannt(10_000, 1_900)], [erkannt(6_000, 1_140)], nichts],
    ["mehr als bezahlt", [brutto!(14_280)], [erkannt(10_000, 1_900)], [erkannt(0, 0)], brutto!(2_380)],
    [
      "zwei Zahlungen, die erste zuerst",
      [netto!(12_000)],
      [erkannt(10_000, 1_900), erkannt(10_000, 1_900)],
      [erkannt(0, 1_900), erkannt(8_000, 1_900)],
      nichts,
    ],
    ["steuerfrei gehört zu keiner Rechnung mit Umsatzsteuer", [steuerfrei!(10_000)], [erkannt(10_000, 1_900)], [erkannt(10_000, 1_900)], steuerfrei!(10_000)],
    ["steuerfrei zu einer, die der Vortrag nicht erkennen lässt", [steuerfrei!(10_000)], [unbekannt(10_000)], [unbekannt(0)], nichts],
    ["zurückgenommen", [brutto!(11_900), brutto!(-11_900)], [erkannt(10_000, 1_900)], [erkannt(10_000, 1_900)], nichts],
    ["Gegenbuchung ohne Nachbuchung", [brutto!(-11_900)], [erkannt(10_000, 1_900)], [erkannt(10_000, 1_900)], brutto!(-11_900)],
    ["zum Teil zurückgenommen", [netto!(10_000), netto!(-4_000)], [erkannt(10_000, 1_900)], [erkannt(4_000, 1_900)], nichts],
    ["Gutschrift", [brutto!(-11_900)], [erkannt(-10_000, -1_900)], [erkannt(0, 0)], nichts],
    [
      "Gutschrift neben einer Rechnung",
      [netto!(-10_000), netto!(20_000)],
      [erkannt(-10_000, -1_900), unbekannt(22_600)],
      [erkannt(0, -1_900), unbekannt(2_600)],
      nichts,
    ],
    ["je Rate ohne Steuer gerundet: Die Cents gehen von der Steuer ab", [netto!(5_001), netto!(5_001)], [erkannt(10_000, 1_900)], [erkannt(0, 1_898)], nichts],
    [
      "samt Steuer zu 19 %, nur der Erlös zu 7 %: der höhere Satz zuerst",
      [netto!(10_000), brutto!(11_900)],
      [erkannt(10_000, 700), erkannt(10_000, 1_900)],
      [erkannt(0, 700), erkannt(0, 0)],
      nichts,
    ],
    ["mehr als ein Cent je Buchung ist keine Rundung", [netto!(5_002), netto!(5_001)], [erkannt(10_000, 1_900)], [erkannt(0, 1_900)], netto!(3)],
    [
      "Rechnung und gleich hohe Gutschrift nehmen einander nicht zurück",
      [netto!(10_000), netto!(-10_000)],
      [erkannt(10_000, 1_900), erkannt(-10_000, -1_900)],
      [erkannt(0, 1_900), erkannt(0, -1_900)],
      nichts,
    ],
  ])("%s", (_, nachbuchungen, posten, rest, offen) => {
    const summe = (liste: readonly object[]) => liste.flatMap((x) => Object.values(x) as number[]).reduce((s, x) => s + x, 0);
    const ergebnis = verrechneNachbuchungen(nachbuchungen, posten);
    expect({ rest: ergebnis.rest, offen: ergebnis.offen }).toEqual({ rest, offen });
    expect(ergebnis.verrechnet).toBe(summe(posten) - summe(rest));
  });
});
