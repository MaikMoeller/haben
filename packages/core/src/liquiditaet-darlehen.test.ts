import { describe, expect, it } from "vitest";
import { darlehenRhythmus, darlehensPosten, darlehensZinsen, type DarlehenVerlauf, type DarlehenZahlung } from "./liquiditaet-darlehen.ts";

const HEUTE = "2026-11-20";
/** Ende des Horizonts „6 Monate“ ab heute */
const BIS = "2027-05-19";

/** Rate am Tag: Tilgung und Zinsen in Cent, als Ausgang wie im Bankabgleich */
const rate = (datum: string, tilgung: number, zinsen = 0): DarlehenZahlung[] => [
  ...(tilgung ? [{ datum, teil: "tilgung" as const, betrag: -tilgung }] : []),
  ...(zinsen ? [{ datum, teil: "zins" as const, betrag: -zinsen }] : []),
];

const darlehen = (zahlungen: DarlehenZahlung[], bestand = 10_000_00): DarlehenVerlauf => ({ id: "d1", name: "Hausbank", bestand, zahlungen });

const posten = (d: DarlehenVerlauf, rest: { heute?: string; bis?: string; bankdatenAb?: string | null } = {}) =>
  darlehensPosten({ darlehen: d, heute: HEUTE, bis: BIS, bundesland: "BY", bankdatenAb: "2026-01-02", ...rest });

const kurz = (d: DarlehenVerlauf, rest?: Parameters<typeof posten>[1]) => posten(d, rest).posten.map((p) => [p.datum, p.betrag]);

describe("Rhythmus der Darlehensraten", () => {
  it("aus dem Abstand der letzten Raten, gerundet auf 1, 3, 6 oder 12 Monate; eine Rate gilt als monatlich", () => {
    expect(darlehenRhythmus(["2026-10-30"])).toBe(1);
    expect(darlehenRhythmus(["2026-09-30", "2026-11-02"])).toBe(1);
    expect(darlehenRhythmus(["2026-03-31", "2026-06-30", "2026-09-30"])).toBe(3);
    expect(darlehenRhythmus(["2025-09-30", "2026-03-31"])).toBe(6);
    expect(darlehenRhythmus(["2024-12-30", "2025-12-30"])).toBe(12);
    // Grenzen: 7 Wochen monatlich, 4 Monate vierteljährlich, 8 Monate halbjährlich, 10 Monate jährlich
    expect(darlehenRhythmus(["2026-01-05", "2026-02-23"])).toBe(1);
    expect(darlehenRhythmus(["2026-01-31", "2026-05-31"])).toBe(3);
    expect(darlehenRhythmus(["2026-01-31", "2026-09-30"])).toBe(6);
    expect(darlehenRhythmus(["2026-01-31", "2026-06-20"])).toBe(6);
    expect(darlehenRhythmus(["2026-01-31", "2026-11-30"])).toBe(12);
    // 8½ Monate sind noch halbjährlich, erst ab 9 jährlich
    expect(darlehenRhythmus(["2026-01-01", "2026-09-16"])).toBe(6);
    // Eine Rate außer der Reihe ändert den Rhythmus nicht: der häufigste der letzten drei Abstände
    expect(darlehenRhythmus(["2026-03-31", "2026-06-30", "2026-09-30", "2026-10-30"])).toBe(3);
  });
});

describe("Darlehensraten fortschreiben", () => {
  it("monatlich am 30. aus Tilgung und Zinsen, am Wochenende am nächsten Werktag, erwartet", () => {
    const d = darlehen([...rate("2026-09-30", 800_00, 200_00), ...rate("2026-10-30", 800_00, 200_00)]);
    const { posten: liste, hinweis } = posten(d);
    expect(hinweis).toBeNull();
    // 30.01.2027 ist ein Samstag, 28.02.2027 ein Sonntag
    expect(liste.map((p) => [p.datum, p.betrag])).toEqual([
      ["2026-11-30", 1000_00],
      ["2026-12-30", 1000_00],
      ["2027-02-01", 1000_00],
      ["2027-03-01", 1000_00],
      ["2027-03-30", 1000_00],
      ["2027-04-30", 1000_00],
    ]);
    expect(liste[0]).toEqual({
      datum: "2026-11-30",
      betrag: 1000_00,
      richtung: "aus",
      text: "Hausbank, Rate wie zuletzt gezahlt",
      quelle: { art: "darlehen", id: "d1" },
      sicherheit: "erwartet",
    });
  });

  it("vierteljährlich zum Monatsende", () => {
    const d = darlehen([...rate("2026-03-31", 1500_00, 400_00), ...rate("2026-06-30", 1500_00, 380_00), ...rate("2026-09-30", 1500_00, 360_00)]);
    // Zinsen sinken mit jeder Rate: keiner doppelt, also der mittlere
    expect(kurz(d)).toEqual([
      ["2026-12-31", 1880_00],
      ["2027-03-31", 1880_00],
    ]);
  });

  it("zum 31.: der 29. Februar verschiebt den Tag nicht, auch nicht bei nur zwei Raten", () => {
    const zwei = darlehen([...rate("2028-01-31", 500_00, 50_00), ...rate("2028-02-29", 500_00, 50_00)]);
    // 30.04.2028 ist ein Sonntag, der 1. Mai ein Feiertag
    expect(kurz(zwei, { heute: "2028-03-05", bis: "2028-05-31" })).toEqual([
      ["2028-03-31", 550_00],
      ["2028-05-02", 550_00],
      ["2028-05-31", 550_00],
    ]);
  });

  it("eine wegen des Wochenendes erst im Folgemonat abgebuchte Rate gehört zum Termin davor", () => {
    // Die Rate zum 31.10.2026 (Samstag) bucht die Bank am Montag, dem 2. November, ab: Die Rate zum 30.11. steht trotzdem
    const d = darlehen([...rate("2026-08-31", 800_00, 200_00), ...rate("2026-09-30", 800_00, 200_00), ...rate("2026-11-02", 800_00, 200_00)]);
    expect(kurz(d, { bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 1000_00],
      ["2026-12-31", 1000_00],
    ]);
  });

  it("der Tag im Monat ist der Termin, nicht der wegen Wochenende oder Feiertag spätere Buchungstag", () => {
    // Zum Monatsende: Der 31.01. und der 28.02.2026 sind Samstage, die Bank bucht am 02.02. und 02.03. ab
    const monatsende = darlehen([...rate("2026-02-02", 800_00, 200_00), ...rate("2026-03-02", 800_00, 200_00), ...rate("2026-03-31", 800_00, 200_00)]);
    expect(kurz(monatsende, { heute: "2026-04-10", bis: "2026-07-31" }).map(([datum]) => datum)).toEqual([
      "2026-04-30",
      "2026-06-01",
      "2026-06-30",
      "2026-07-31",
    ]);
    // Zum 1.: Neujahr und der Sonntag, 01.02.2026, schieben die Abbuchung auf den 2.
    const erster = darlehen([...rate("2025-12-01", 800_00, 200_00), ...rate("2026-01-02", 800_00, 200_00), ...rate("2026-02-02", 800_00, 200_00)]);
    expect(kurz(erster, { heute: "2026-02-10", bis: "2026-06-30" }).map(([datum]) => datum)).toEqual(["2026-03-02", "2026-04-01", "2026-05-04", "2026-06-01"]);
    // Zum 15.: Der 15.02. und 15.03.2026 sind Sonntage
    const mitte = darlehen([...rate("2026-02-16", 800_00, 200_00), ...rate("2026-03-16", 800_00, 200_00), ...rate("2026-04-15", 800_00, 200_00)]);
    expect(kurz(mitte, { heute: "2026-04-20", bis: "2026-07-31" }).map(([datum]) => datum)).toEqual(["2026-05-15", "2026-06-15", "2026-07-15"]);
  });

  it("Feiertage im Bundesland und nur die letzten drei Abbuchungen bestimmen den Tag", () => {
    // Zum 6.: Heilige Drei Könige ist in Bayern Feiertag, die Bank bucht am 07.01.2026 ab; der 06.04.2026 ist Ostermontag
    const sechster = darlehen([...rate("2026-01-07", 800_00, 200_00), ...rate("2026-02-06", 800_00, 200_00)]);
    expect(kurz(sechster, { heute: "2026-02-10", bis: "2026-04-30" }).map(([datum]) => datum)).toEqual(["2026-03-06", "2026-04-07"]);
    // Früher zum 15., seit April zum Monatsende
    const gewechselt = darlehen(
      ["2026-01-15", "2026-02-16", "2026-03-16", "2026-04-30", "2026-06-01", "2026-06-30"].flatMap((datum) => rate(datum, 800_00, 200_00)),
    );
    expect(kurz(gewechselt, { heute: "2026-07-10", bis: "2026-08-31" }).map(([datum]) => datum)).toEqual(["2026-07-31", "2026-08-31"]);
  });

  it("eine bis zu drei Tage vor dem Termin abgebuchte Rate gehört zu ihm", () => {
    // Zum Monatsende: Den 31.01.2027 (Sonntag) bucht die Bank schon am Freitag, dem 29., ab; keine Rate zum 01.02. steht offen
    const d = darlehen([...rate("2026-11-30", 800_00, 200_00), ...rate("2026-12-31", 800_00, 200_00), ...rate("2027-01-29", 800_00, 200_00)]);
    expect(kurz(d, { heute: "2027-02-10", bis: "2027-03-31" }).map(([datum]) => datum)).toEqual(["2027-03-01", "2027-03-31"]);
  });

  it("auch drei Tage vor dem Termin abgebucht gehört die Rate zu ihm", () => {
    // Zum 15.: Der 15.02. und 15.03.2026 sind Sonntage; die Bank bucht im März schon am Donnerstag, dem 12., ab
    const d = darlehen([...rate("2026-01-15", 800_00, 200_00), ...rate("2026-02-16", 800_00, 200_00), ...rate("2026-03-12", 800_00, 200_00)]);
    expect(kurz(d, { heute: "2026-03-20", bis: "2026-05-31" }).map(([datum]) => datum)).toEqual(["2026-04-15", "2026-05-15"]);
  });

  it("Tilgung und Zinsen an verschiedenen Tagen: je Teil ein eigener Termin", () => {
    // Tilgung zum 1. (01.11.2026 ist ein Sonntag), Zinsen zum 30. (31.08. Montag nach dem Sonntag, 30.08.)
    const d = darlehen([
      ...["2026-09-01", "2026-10-01", "2026-11-02"].flatMap((datum) => rate(datum, 800_00)),
      ...["2026-08-31", "2026-09-30", "2026-10-30"].flatMap((datum) => rate(datum, 0, 200_00)),
    ]);
    // 01.01.2027 ist Neujahr, danach ein Wochenende
    expect(kurz(d, { bis: "2027-01-31" })).toEqual([
      ["2026-11-30", 200_00],
      ["2026-12-01", 800_00],
      ["2026-12-30", 200_00],
      ["2027-01-04", 800_00],
    ]);
  });

  it("Sicherheit und letzter Termin je Teil, ohne Sondertilgung", () => {
    // Zinsen dreimal, Tilgung erst einmal: Die Rate am selben Tag ist geschätzt
    const neu = darlehen([...rate("2026-08-31", 0, 200_00), ...rate("2026-09-30", 0, 200_00), ...rate("2026-10-30", 800_00, 200_00)]);
    expect(posten(neu, { bis: "2026-11-30" }).posten.map((p) => [p.datum, p.betrag, p.sicherheit])).toEqual([["2026-11-30", 1000_00, "geschaetzt"]]);
    // Eine Rate und eine Sondertilgung am 10.12.: geschätzt, und die Rate zum 30.11. bleibt überfällig
    const sonder = darlehen([...rate("2026-10-30", 800_00), ...rate("2026-12-10", 5000_00)]);
    expect(posten(sonder, { heute: "2026-12-20", bis: "2026-12-31" }).posten.map((p) => [p.datum, p.betrag, p.sicherheit])).toEqual([
      ["2026-11-30", 800_00, "geschaetzt"],
      ["2026-12-30", 800_00, "geschaetzt"],
    ]);
  });

  it("Tilgungen enden am Bestand, die letzte tilgt den Rest und heißt Schlussrate", () => {
    const d = darlehen([...rate("2026-09-30", 800_00, 20_00), ...rate("2026-10-30", 800_00, 20_00)], 2000_00);
    const liste = posten(d).posten;
    expect(liste.map((p) => [p.datum, p.betrag, p.text])).toEqual([
      ["2026-11-30", 820_00, "Hausbank, Rate wie zuletzt gezahlt"],
      ["2026-12-30", 820_00, "Hausbank, Rate wie zuletzt gezahlt"],
      ["2027-02-01", 420_00, "Hausbank, Schlussrate"],
    ]);
    // Getilgt: kein Bestand, keine Rate, auch keine Zinsen
    expect(posten(darlehen(d.zahlungen as DarlehenZahlung[], 0))).toEqual({ posten: [], hinweis: null });
  });

  it("nur Zinsen (endfälliges Darlehen): ohne Kappung bis zum Ende des Horizonts", () => {
    const d = darlehen([...rate("2026-06-30", 0, 300_00), ...rate("2026-09-30", 0, 300_00)], 50_000_00);
    // 30.06. und 30.09. sind Monatsenden: weiter zum Monatsende
    expect(kurz(d, { bis: "2027-12-31" })).toEqual([
      ["2026-12-31", 300_00],
      ["2027-03-31", 300_00],
      ["2027-06-30", 300_00],
      ["2027-09-30", 300_00],
      ["2027-12-31", 300_00],
    ]);
  });

  it("eine Sondertilgung wird nicht fortgeschrieben, am Tag einer Rate wie an einem eigenen Tag", () => {
    // Zum Monatsende; der 31.10.2026 ist ein Samstag
    const amSelbenTag = darlehen([...rate("2026-08-31", 800_00, 200_00), ...rate("2026-09-30", 800_00, 200_00), ...rate("2026-11-02", 5800_00, 200_00)]);
    expect(kurz(amSelbenTag, { bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 1000_00],
      ["2026-12-31", 1000_00],
    ]);
    // Eigener Tag ohne Zinsen: keine Rate, der Rhythmus bleibt beim 30.
    const eigenerTag = darlehen([...rate("2026-09-30", 800_00, 200_00), ...rate("2026-10-30", 800_00, 200_00), ...rate("2026-11-15", 5000_00)]);
    expect(kurz(eigenerTag, { bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 1000_00],
      ["2026-12-30", 1000_00],
    ]);
    // Vierteljährlich mit Sondertilgung dazwischen: Der kurze Abstand zur Sondertilgung macht die Rate nicht monatlich
    const quartal = darlehen([...rate("2026-06-30", 1500_00, 300_00), ...rate("2026-09-30", 1500_00, 300_00), ...rate("2026-10-15", 5000_00)]);
    expect(kurz(quartal)).toEqual([
      ["2026-12-31", 1800_00],
      ["2027-03-31", 1800_00],
    ]);
  });

  it("Gebühren und Auszahlung zählen nicht zur Rate", () => {
    const d = darlehen([
      { datum: "2026-09-01", teil: "auszahlung", betrag: 10_000_00 },
      { datum: "2026-09-01", teil: "gebuehr", betrag: -150_00 },
      ...rate("2026-09-30", 800_00, 200_00),
      { datum: "2026-10-30", teil: "gebuehr", betrag: -10_00 },
      ...rate("2026-10-30", 800_00, 200_00),
    ]);
    expect(kurz(d, { bis: "2026-11-30" })).toEqual([["2026-11-30", 1000_00]]);
  });

  it("nur eine Rate: monatlich angenommen und geschätzt", () => {
    const liste = posten(darlehen(rate("2026-11-02", 700_00, 100_00)), { bis: "2027-01-10" }).posten;
    expect(liste.map((p) => [p.datum, p.betrag, p.sicherheit, p.text])).toEqual([
      ["2026-12-02", 800_00, "geschaetzt", "Hausbank, Rate wie zuletzt gezahlt, monatlich angenommen"],
      ["2027-01-04", 800_00, "geschaetzt", "Hausbank, Rate wie zuletzt gezahlt, monatlich angenommen"],
    ]);
  });

  it("ruhend: nach zwei Intervallen und 30 Tagen ohne Rate steht nichts mehr", () => {
    // Letzte Rate 30.07.: 30.09. plus 30 Tage liegt vor heute
    const ruhend = darlehen([...rate("2026-06-30", 800_00, 200_00), ...rate("2026-07-30", 800_00, 200_00)]);
    expect(posten(ruhend)).toEqual({ posten: [], hinweis: null });
    // Letzte Rate zum Monatsende August: 31.10. plus 30 Tage ist der 30.11., also noch nicht ruhend; der 31.10. ist ein Samstag
    const knapp = darlehen([...rate("2026-07-31", 800_00, 200_00), ...rate("2026-08-31", 800_00, 200_00)]);
    expect(kurz(knapp, { bis: "2026-11-30" })).toEqual([
      ["2026-09-30", 1000_00],
      ["2026-11-02", 1000_00],
      ["2026-11-30", 1000_00],
    ]);
    // Vierteljährlich ruht es erst nach zwei Quartalen und 30 Tagen: Die Rate zum 30.09. steht überfällig
    const quartal = darlehen([...rate("2026-03-31", 1500_00, 300_00), ...rate("2026-06-30", 1500_00, 300_00)]);
    expect(kurz(quartal).map(([datum]) => datum)).toEqual(["2026-09-30", "2026-12-31", "2027-03-31"]);
  });

  it("ruhend genau ab dem Tag nach zwei Intervallen und 30 Tagen", () => {
    // Letzte Rate zum 31.08.: 31.10. plus 30 Tage ist der 30.11.
    const d = darlehen([...rate("2026-07-31", 800_00, 200_00), ...rate("2026-08-31", 800_00, 200_00)]);
    expect(kurz(d, { heute: "2026-11-30", bis: "2026-12-31" }).map(([datum]) => datum)).toEqual(["2026-09-30", "2026-11-02", "2026-11-30", "2026-12-31"]);
    expect(kurz(d, { heute: "2026-12-01", bis: "2026-12-31" })).toEqual([]);
  });

  it("überfällig nur nach dem ersten Bankumsatz, ohne Bankumsätze nie", () => {
    const d = darlehen([...rate("2026-08-31", 800_00, 200_00), ...rate("2026-09-30", 800_00, 200_00)]);
    // Rate zum 31.10. (Samstag) am Montag, dem 2. November
    expect(kurz(d, { bis: "2026-11-30" })).toEqual([
      ["2026-11-02", 1000_00],
      ["2026-11-30", 1000_00],
    ]);
    expect(kurz(d, { bis: "2026-11-30", bankdatenAb: "2026-11-02" })).toEqual([["2026-11-30", 1000_00]]);
    expect(kurz(d, { bis: "2026-11-30", bankdatenAb: null })).toEqual([["2026-11-30", 1000_00]]);
  });

  it("ein Termin heute ist nicht überfällig und steht auch ohne Bankumsätze", () => {
    const d = darlehen([...rate("2026-09-30", 800_00, 200_00), ...rate("2026-10-30", 800_00, 200_00)]);
    expect(kurz(d, { heute: "2026-11-30", bis: "2026-12-31", bankdatenAb: null })).toEqual([
      ["2026-11-30", 1000_00],
      ["2026-12-30", 1000_00],
    ]);
  });

  it("Tage ohne Ausgang und ohne Zinsen", () => {
    // Eine Erstattung an einem eigenen Tag ist keine Rate: Die Rate zum 30.11. bleibt überfällig
    const erstattung = darlehen([...rate("2026-09-30", 500_00), ...rate("2026-10-30", 500_00), { datum: "2026-12-02", teil: "tilgung", betrag: 50_00 }]);
    expect(kurz(erstattung, { heute: "2026-12-10", bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 500_00],
      ["2026-12-30", 500_00],
    ]);
    // Eine Rücklastschrift am Tag der Rate hebt sie auf: Der Tag zählt nicht, die Rate zum 30.11. bleibt überfällig
    const zurueck = darlehen([
      ...rate("2026-09-30", 500_00),
      ...rate("2026-10-30", 500_00),
      ...rate("2026-11-30", 500_00),
      { datum: "2026-11-30", teil: "tilgung", betrag: 500_00 },
    ]);
    expect(kurz(zurueck, { heute: "2026-12-10", bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 500_00],
      ["2026-12-30", 500_00],
    ]);
    // Zahlt das Darlehen seit den letzten drei Raten keine Zinsen mehr, zählen auch Tage ohne Zinsen
    const zinslos = darlehen(
      ["2026-07-30", "2026-08-31", "2026-09-30", "2026-10-30"].flatMap((datum) => rate(datum, 800_00)).concat(rate("2026-06-30", 800_00, 200_00)),
    );
    expect(kurz(zinslos, { bis: "2026-12-31" })).toEqual([
      ["2026-11-30", 800_00],
      ["2026-12-30", 800_00],
    ]);
  });

  it("ohne Rate ein Hinweis, mit Bestand; nur Gebühren sind keine Rate", () => {
    expect(posten(darlehen([]))).toEqual({ posten: [], hinweis: "Für das Darlehen „Hausbank“ ist noch keine Rate zugeordnet; sie fehlt in der Vorschau." });
    expect(posten(darlehen([{ datum: "2026-10-01", teil: "gebuehr", betrag: -50_00 }])).hinweis).not.toBeNull();
    expect(posten(darlehen([], 0))).toEqual({ posten: [], hinweis: null });
  });
});

describe("Darlehenszinsen im Planjahr (#1611)", () => {
  const JAHR = { von: "2027-01-01", bis: "2027-12-31" };
  const zinsen = (d: DarlehenVerlauf, heute = "2027-02-10") => darlehensZinsen({ darlehen: d, heute, jahr: JAHR, bundesland: "BY" });

  it("gezahlte Zinsen des Jahres mit ihrem Betrag, danach wie zuletzt gezahlt; Tilgung und Vorjahr zählen nicht", () => {
    const d = darlehen([...rate("2026-11-30", 500_00, 90_00), ...rate("2026-12-30", 500_00, 80_00), ...rate("2027-02-01", 500_00, 80_00)], 90_000_00);
    const { posten: liste, getilgt } = zinsen(d);
    expect(getilgt).toBe(false);
    expect(liste.slice(0, 3)).toEqual([
      { datum: "2027-02-01", betrag: 80_00 },
      { datum: "2027-03-01", betrag: 80_00 },
      { datum: "2027-03-30", betrag: 80_00 },
    ]);
    expect(liste).toHaveLength(12);
  });

  it("endet mit der Tilgung; vor dem Jahr getilgt oder ohne Bestand kommt nichts mehr", () => {
    const raten = [...rate("2026-10-30", 500_00, 80_00), ...rate("2026-11-30", 500_00, 80_00)];
    expect(zinsen(darlehen(raten, 1_500_00), "2026-12-01").posten.map((z) => z.datum)).toEqual(["2027-02-01", "2027-03-01"]);
    expect(zinsen(darlehen(raten, 1_500_00), "2026-12-01").getilgt).toBe(false);
    expect(zinsen(darlehen(raten, 400_00), "2026-12-01")).toEqual({ posten: [], getilgt: true });
    expect(zinsen(darlehen(raten, 0))).toEqual({ posten: [], getilgt: true });
    // Im Jahr getilgt: Was gezahlt ist, bleibt
    expect(zinsen(darlehen([...raten, ...rate("2027-01-04", 500_00, 70_00)], 0))).toEqual({ posten: [{ datum: "2027-01-04", betrag: 70_00 }], getilgt: true });
  });

  it("eine Rate vor heute, die noch nicht zugeordnet ist, zählt mit", () => {
    const d = darlehen([...rate("2026-11-30", 500_00, 80_00), ...rate("2026-12-30", 500_00, 80_00)], 90_000_00);
    expect(zinsen(d, "2027-03-15").posten[0]).toEqual({ datum: "2027-02-01", betrag: 80_00 });
    expect(zinsen(d, "2027-03-15").posten).toHaveLength(12);
  });

  it("ohne Zinszahlung weiß Haben nichts: kein Betrag, aber auch nicht getilgt", () => {
    expect(zinsen(darlehen([]))).toEqual({ posten: [], getilgt: false });
  });

  it("ruht der Zins im Jahr bei offenem Bestand, ist nichts bekannt; das Jahr zählt dabei höchstens bis zu seinem Ende", () => {
    const raten = ["2026-10-15", "2026-11-16", "2026-12-15", "2027-01-15"].flatMap((tag) => rate(tag, 500_00, 80_00));
    const d = darlehen(raten, 90_000_00);
    expect(zinsen(d, "2027-03-20").posten).toHaveLength(12);
    expect(zinsen(d, "2027-08-01")).toEqual({ posten: [], getilgt: false });
    // Im Jahr darauf betrachtet: Bis zum Jahresende gezahlt ist nicht ruhend, auch wenn danach nichts mehr kam
    const ganz = Array.from({ length: 13 }, (_, i) => (i === 0 ? "2026-12-15" : `2027-${String(i).padStart(2, "0")}-15`)).flatMap((tag) =>
      rate(tag, 500_00, 80_00),
    );
    expect(zinsen(darlehen(ganz, 90_000_00), "2028-08-01").posten).toHaveLength(12);
    expect(zinsen(d, "2028-02-01")).toEqual({ posten: [], getilgt: false });
  });

  it("Jahresrate: gezahlt und bis zum Jahresende kein Termin mehr, sie zählt", () => {
    const d = darlehen([...rate("2026-01-15", 500_00, 300_00), ...rate("2027-01-15", 500_00, 280_00)], 90_000_00);
    expect(zinsen(d, "2027-12-20").posten).toEqual([{ datum: "2027-01-15", betrag: 280_00 }]);
  });

  it("die erste Zinszahlung überhaupt liegt im Jahr und ruht: Ohne Vorjahr zählt, was gezahlt ist", () => {
    const d = darlehen(rate("2027-01-15", 500_00, 80_00), 90_000_00);
    expect(zinsen(d, "2027-08-01").posten).toEqual([{ datum: "2027-01-15", betrag: 80_00 }]);
  });

  it("ruht der Zins, endet aber die Tilgung vor dem Jahr, ist das Darlehen getilgt", () => {
    const d = darlehen(Array.from({ length: 10 }, (_, i) => rate(`2026-${String(i + 1).padStart(2, "0")}-15`, 500_00, i < 6 ? 10_00 : 0)).flat(), 1_000_00);
    expect(zinsen(d, "2026-11-01")).toEqual({ posten: [], getilgt: true });
  });
});
