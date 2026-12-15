import { describe, expect, it } from "vitest";
import { euerZeileLabel, form43Anteile, type BwaEuerPosten, type BwaQuelle } from "./bwa.ts";
import { anlagenVermerk, form43Nachweis, nachweisOrdnung } from "./bwa-nachweis.ts";
import type { EuerKontoZeile } from "./journal-euer.ts";
import { EXPENSE_CATEGORIES } from "./posting.ts";

/* Kontennachweis der Form 43 (#1635) aus den Anteilen, nur im Zeitraum. Alle Daten sind erfunden. */

const quelle = (id: string, anlage?: BwaQuelle["anlage"]): BwaQuelle => ({
  buchungId: id,
  sourceType: anlage ? "asset" : "document",
  sourceId: id,
  rechnungId: null,
  belegId: anlage ? null : id,
  konto: "1200",
  buchungsdatum: "2026-03-05",
  ...(anlage ? { anlage } : {}),
});

const posten = (
  datum: string,
  zeilen: BwaEuerPosten["zeilen"],
  q: BwaQuelle,
  bewirtungNichtAbziehbar = 0,
  konten?: Partial<Record<EuerKontoZeile, [string, number][]>>,
  gewerbesteuerNichtAbziehbar = 0,
): BwaEuerPosten => ({
  datum,
  kontenrahmen: "SKR03",
  zeilen,
  bewirtungNichtAbziehbar,
  geschenkeNichtAbziehbar: 0,
  gewerbesteuerNichtAbziehbar,
  quelle: q,
  ...(konten
    ? {
        konten: Object.entries(konten).flatMap(([zeile, je]) =>
          (je ?? []).map(([konto, betrag]) => ({ zeile: zeile as EuerKontoZeile, kontenrahmen: "SKR03" as const, konto, betrag })),
        ),
      }
    : {}),
});

/** Namen wie der Server sie liefert, hier erfunden */
const kontoName = (_: string, konto: string) => `Konto ${konto}`;

const kamera = { id: "a1", name: "Kamera", ausPlan: true };
const maerz = { von: "2026-03-01", bis: "2026-03-31" };

const alle = [
  // Zwei Belege derselben Kategorie stehen zusammen auf ihrem Konto. Der erste bringt seine Konten aus den Buchungszeilen mit,
  // der zweite nicht (etwa aus dem Nebenbuch): Seine Kosten stehen beim Konto der Kategorie, seine Vorsteuer ohne Konto
  posten("2026-03-05", { "ausgabe:edv": 20_000, vorsteuer: 3_800 }, quelle("b1"), 0, { "ausgabe:edv": [["4806", 20_000]], vorsteuer: [["1576", 3_800]] }),
  posten("2026-03-20", { "ausgabe:edv": 5_000, vorsteuer: 950 }, quelle("b2")),
  // Zahlung einer Rechnung mit 19 % und 7 %: Erlöse netto je Erlöskonto, die Umsatzsteuer je Steuerkonto
  posten("2026-03-12", { einnahmenSteuerpflichtig: 10_000, vereinnahmteUst: 1_660 }, quelle("z1"), 0, {
    einnahmenSteuerpflichtig: [
      ["8400", 8_000],
      ["8300", 2_000],
    ],
    vereinnahmteUst: [
      ["1776", 1_520],
      ["1771", 140],
    ],
  }),
  // Umsatzsteuer an das Finanzamt
  posten("2026-03-10", { gezahlteUst: 98_000 }, quelle("u1"), 0, { gezahlteUst: [["1780", 98_000]] }),
  // Außerhalb des Zeitraums: nicht im Nachweis
  posten("2026-04-02", { "ausgabe:edv": 7_000 }, quelle("b3")),
  // Bewirtung: 30 % nicht abziehbar, bei den Werbe- und Reisekosten und in der Überleitung. Mit Konto aus der Buchungszeile
  // steht das Konto mit dem vollen Betrag wie im Kontenblatt; ohne (etwa aus altem Nebenbuch) der Teil ohne Konto
  posten("2026-03-11", { "ausgabe:bewirtung": 14_000 }, quelle("b7"), 6_000, {
    "ausgabe:bewirtung": [["4654", 14_000]],
    bewirtungNichtAbziehbar: [["4654", 6_000]],
  }),
  posten("2026-03-11", { "ausgabe:bewirtung": 7_000 }, quelle("b4"), 3_000),
  // Gewerbesteuer: ganz nicht abziehbar, bei den Steuern und in der Überleitung mit ihrem Konto
  posten("2026-03-16", {}, quelle("g1"), 0, { gewerbesteuerNichtAbziehbar: [["4320", 50_000]] }, 50_000),
  // Kamera: Monatsanteil und Abweichung der Jahres-AfA im März, der Anteil im April zählt nicht
  posten("2026-03-31", { afa: 5_000 }, quelle("", { ...kamera, verteilung: "anteilig" })),
  posten("2026-03-31", { afa: 120 }, quelle("", { ...kamera, verteilung: "abweichung" })),
  posten("2026-04-30", { afa: 5_000 }, quelle("", { ...kamera, verteilung: "anteilig" })),
  // Gebuchte Sonder-AfA einer anderen Anlage ohne Verteilung
  posten("2026-03-15", { sonderAfa: 40_000 }, quelle("s1", { id: "a2", name: "Drehbank", ausPlan: false })),
  // Ein Betrag, der sich im Zeitraum aufhebt, fehlt
  posten("2026-03-02", { "ausgabe:software": 1_000 }, quelle("b5")),
  posten("2026-03-03", { "ausgabe:software": -1_000 }, quelle("b6")),
].flatMap(form43Anteile);

describe("Kontennachweis Form 43", () => {
  const nachweis = form43Nachweis(alle, maerz, kontoName);
  const zeile = (key: string) => nachweis.find((z) => z.key === key);

  it("je Zeile der BWA mit Beträgen, in der Reihenfolge der Form, ohne leere Zeilen", () => {
    expect(nachweis.map((z) => z.key)).toEqual([
      "erloese",
      "umsatzsteuer",
      "steuernVersicherungenBeitraege",
      "werbeReise",
      "instandhaltung",
      "abschreibungen",
      "vorsteuer",
      "ustZahlung",
      "nichtAbziehbar",
    ]);
    expect(zeile("instandhaltung")?.label).toBe("Instandhaltung und Werkzeuge");
  });

  it("je Konto der Buchungszeilen mit Name, nur der Zeitraum; ohne Konto das der Kategorie, sonst die Zeile der EÜR", () => {
    expect(EXPENSE_CATEGORIES.edv.SKR03).toBe("4806");
    expect(zeile("instandhaltung")?.posten).toEqual([{ konto: "4806", bezeichnung: "Konto 4806", betrag: 25_000 }]);
    expect(zeile("vorsteuer")?.posten).toEqual([
      { konto: "1576", bezeichnung: "Konto 1576", betrag: 3_800 },
      { konto: null, bezeichnung: euerZeileLabel("vorsteuer"), betrag: 950 },
    ]);
  });

  it("Erlöse netto je Erlöskonto, Umsatzsteuer und Zahlungen an das Finanzamt je Steuerkonto", () => {
    const konten = (key: string) => zeile(key)?.posten.map((p) => [p.konto, p.bezeichnung, p.betrag]);
    expect(konten("erloese")).toEqual([
      ["8300", "Konto 8300", 2_000],
      ["8400", "Konto 8400", 8_000],
    ]);
    expect(konten("umsatzsteuer")).toEqual([
      ["1771", "Konto 1771", 140],
      ["1776", "Konto 1776", 1_520],
    ]);
    expect(konten("ustZahlung")).toEqual([["1780", "Konto 1780", 98_000]]);
  });

  it("Konto mit nicht abziehbarem Teil: bei der Kostenart voll wie im Kontenblatt mit Vermerk, in der Überleitung der Teil", () => {
    expect(EXPENSE_CATEGORIES.bewirtung.SKR03).toBe("4650");
    expect(zeile("werbeReise")?.posten.map((p) => [p.konto, p.betrag, p.vermerk])).toEqual([
      ["4650", 7_000, undefined],
      ["4654", 20_000, "davon 60,00\u00a0€ nicht abziehbar"],
      [null, 3_000, undefined],
    ]);
    expect(zeile("steuernVersicherungenBeitraege")?.posten).toEqual([{ konto: "4320", bezeichnung: "Konto 4320", betrag: 50_000, vermerk: "nicht abziehbar" }]);
    expect(zeile("nichtAbziehbar")?.posten).toEqual([
      { konto: "4320", bezeichnung: "Konto 4320", betrag: 50_000, vermerk: "nicht abziehbar" },
      { konto: "4654", bezeichnung: "Konto 4654", betrag: 6_000, vermerk: "nicht abziehbar" },
      { konto: null, bezeichnung: expect.stringMatching(/^Nicht abziehbarer Teil/), betrag: 3_000 },
    ]);
  });

  it("AfA je Anlage mit Vermerk, nach den Konten; ohne Verteilung „gebucht“", () => {
    expect(zeile("abschreibungen")?.posten).toEqual([
      { konto: null, bezeichnung: "Drehbank", betrag: 40_000, vermerk: "gebucht" },
      { konto: null, bezeichnung: "Kamera", betrag: 5_120, vermerk: "anteilig, Abweichung der Jahres-AfA" },
    ]);
    expect(nachweis.every((z) => z.davon.length === 0)).toBe(true);
  });

  it("je Zeile ergibt der Nachweis den Betrag der Zeile", () => {
    const summe = (key: string) => zeile(key)!.posten.reduce((s, p) => s + p.betrag, 0);
    const imMaerz = alle.filter((a) => a.datum >= maerz.von && a.datum <= maerz.bis);
    for (const z of nachweis)
      expect(summe(z.key), z.key).toBe(
        imMaerz.filter((a) => (z.key === "nichtAbziehbar" ? a.euerZeile === "nichtAbziehbar" : a.zeile === z.key)).reduce((s, a) => s + a.betrag, 0),
      );
  });
});

describe("Reihenfolge im Kontennachweis", () => {
  it("Konten aufsteigend, dann Zeilen der EÜR ohne Konto, dann Anlagen, je nach Bezeichnung", () => {
    const posten = [
      { konto: null, bezeichnung: "Kamera", betrag: 1, vermerk: "anteilig" },
      { konto: null, bezeichnung: "Gezahlte Vorsteuerbeträge", betrag: 1 },
      { konto: "4964", bezeichnung: "Software", betrag: 1 },
      { konto: null, bezeichnung: "Auto", betrag: 1, vermerk: "anteilig" },
      { konto: "4920", bezeichnung: "Telefon", betrag: 1 },
    ];
    expect([...posten].sort(nachweisOrdnung).map((p) => p.bezeichnung)).toEqual(["Telefon", "Software", "Gezahlte Vorsteuerbeträge", "Auto", "Kamera"]);
  });
});

describe("Vermerk einer Anlage", () => {
  it("nennt die Verteilungen in fester Folge; ohne Verteilung aus dem Plan oder gebucht", () => {
    expect(anlagenVermerk(new Set(["abweichung", "voll"]), true)).toBe("voll im Anschaffungsmonat, Abweichung der Jahres-AfA");
    expect(anlagenVermerk(new Set(), true)).toBe("laut Anlagenverzeichnis");
    expect(anlagenVermerk(new Set(), false)).toBe("gebucht");
  });

  it("gemietetes oder geleastes Fahrzeug (#3085): noch nicht gebucht bzw. gebucht", () => {
    expect(anlagenVermerk(new Set(), true, true)).toBe("noch nicht gebucht");
    expect(anlagenVermerk(new Set(), false, true)).toBe("gebucht");
    const leasingwagen = { id: "f1", name: "Leasingwagen", ausPlan: true, fahrzeug: true } as const;
    const [zeile] = form43Nachweis(form43Anteile(posten("2026-03-31", { privateKfz: 20_000 }, quelle("f1", leasingwagen))), maerz, kontoName);
    expect(zeile?.posten).toEqual([{ konto: null, bezeichnung: "Leasingwagen", betrag: 20_000, vermerk: "noch nicht gebucht" }]);
  });
});
