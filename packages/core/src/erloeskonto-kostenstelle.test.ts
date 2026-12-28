import { describe, expect, it } from "vitest";
import { type InvoiceRevenuePosition, schlussErloesPositionen } from "./invoice-revenue.ts";
import { korrekturNachStand } from "./schluss-korrektur.ts";

/*
 * Rund um eine Schlussrechnung geht die Kostenstelle vor dem eigenen Erlöskonto (#1281): Stehen Teilleistung, Schlussrechnung und
 * Korrektur auf verschiedenen Konten, bleibt der Erlös je Kostenstelle derselbe wie ohne eigene Konten.
 */
type Position = InvoiceRevenuePosition;
const position = (kost1: string | null | undefined, net: number, konto?: string): Position => ({
  taxRate: 1900,
  net,
  ...(kost1 ? { kost1 } : {}),
  ...(konto ? { konto } : {}),
});
const ohneKonto = (positionen: Position[]): Position[] => positionen.map(({ konto: _, frueheresKonto: _f, ...rest }) => rest);
const summe = (positionen: readonly Position[]) => positionen.reduce((s, { net }) => s + net, 0);

function jeKost1(positionen: readonly Position[]) {
  const summen = new Map<string, number>();
  for (const { kost1, net } of positionen) summen.set(kost1 ?? "ohne", (summen.get(kost1 ?? "ohne") ?? 0) + net);
  return Object.fromEntries([...summen].filter(([, net]) => net !== 0));
}

function schluss(positionen: Position[], teil: Position[]) {
  const steuern = (base: number) => [{ rate: 1900 as const, base, tax: 0 }];
  const abzug = summe(teil);
  return schlussErloesPositionen(positionen, steuern(summe(positionen) - abzug), new Map([["teil", steuern(abzug)]]), new Map([["teil", teil]]));
}

/** Fester Zufallsgenerator (LCG), damit ein Fehlschlag wiederholbar ist */
function zufall(start: number) {
  // let: Der Generator schreibt seinen Zustand fort
  let zustand = start;
  return (n: number) => {
    zustand = (zustand * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((zustand / 2_147_483_648) * (n + 1));
  };
}
const KOSTENSTELLEN = ["PV", "LEHRE", undefined];
const KONTEN = [undefined, "8410", "8415"];

describe("Teilleistung auf einem anderen Konto als die Schlussrechnung", () => {
  it.each([
    { name: "eigenes, dann eingebautes", teil: position("PV", 20_000, "8410"), konto: undefined },
    { name: "aus einem früheren Kontenrahmen", teil: { ...position("PV", 20_000), frueheresKonto: "8410" }, konto: undefined },
    { name: "eingebautes, dann eigenes", teil: position("PV", 20_000), konto: "8410" },
  ])("geht bei ihrer Kostenstelle ab: $name", ({ teil, konto }) => {
    const verteilung = schluss([position("PV", 40_000, konto), position("LEHRE", 30_000)], [teil]);
    expect(jeKost1(verteilung.get("teil")!)).toEqual({ PV: 20_000 });
    expect(jeKost1(verteilung.get(null)!)).toEqual({ PV: 20_000, LEHRE: 30_000 });
  });

  it("geht zuerst auf ihrem Konto ab, den Rest auf den anderen der Kostenstelle", () => {
    const leistungen = [position("PV", 40_000), position("PV", 10_000, "8410"), position("LEHRE", 30_000)];
    expect(schluss(leistungen, [position("PV", 25_000, "8410")]).get("teil")).toEqual([position("PV", 15_000), position("PV", 10_000, "8410")]);
  });

  it("mindert in beliebigen Fällen jede Kostenstelle wie ohne eigene Konten", () => {
    const bis = zufall(1281);
    for (const _ of Array.from({ length: 1_000 })) {
      const belege = [6, 3].map((anzahl, i) =>
        Array.from({ length: anzahl }, () => position(KOSTENSTELLEN[bis(2)], (bis(9) === 0 ? -1 : 1) * (1 + bis(i ? 20_000 : 60_000)), KONTEN[bis(2)])),
      );
      const [leistungen, teil] = belege as [Position[], Position[]];
      if (summe(teil) <= 0 || summe(leistungen) < summe(teil)) continue;
      const mit = schluss(leistungen, teil);
      const ohne = schluss(ohneKonto(leistungen), ohneKonto(teil));
      expect(summe(mit.get("teil")!)).toBe(summe(teil));
      for (const id of ["teil", null]) {
        const [a, b] = [jeKost1(mit.get(id)!), jeKost1(ohne.get(id)!)];
        // Was die Schlussrechnung bei der Kostenstelle nicht berechnet, verteilt sich nach den Zeilen und rundet je Konto
        for (const kost1 of ["PV", "LEHRE", "ohne"]) expect(Math.abs((a[kost1] ?? 0) - (b[kost1] ?? 0)), JSON.stringify(belege)).toBeLessThanOrEqual(3);
      }
    }
  });
});

describe("Korrektur auf einem anderen Konto als der gebuchte Erlös", () => {
  // 300,00 € angezahlt ohne Kostenstelle, 200,00 € Teilleistung auf dem eigenen Konto
  const stand = {
    berechnet: [position("PV", 70_000), position("LEHRE", 30_000)],
    gebucht: [position("PV", 29_000), position("LEHRE", 21_000), position(undefined, 30_000), position("PV", 20_000, "8410")],
  };

  it("sucht den Rest zuerst in der eigenen Kostenstelle", () => {
    for (const kost1 of ["PV", "LEHRE"]) {
      const korrektur = [position(kost1, -10_000)];
      const ohne = korrekturNachStand(korrektur, { berechnet: stand.berechnet, gebucht: ohneKonto(stand.gebucht) });
      expect(jeKost1(korrekturNachStand(korrektur, stand))).toEqual(jeKost1(ohne));
    }
  });

  it("nimmt in beliebigen Fällen je Kostenstelle dasselbe zurück wie ohne eigene Konten", () => {
    const bis = zufall(3593);
    for (const _ of Array.from({ length: 1_000 })) {
      const berechnet = Array.from({ length: 5 }, () => position(KOSTENSTELLEN[bis(2)], 1 + bis(50_000), KONTEN[bis(2)]));
      const verschoben = berechnet.map(({ net }) => bis(net));
      const gebucht = berechnet.flatMap((zeile, i) => [
        { ...zeile, net: zeile.net - verschoben[i]! },
        position(bis(1) ? zeile.kost1 : undefined, verschoben[i]!, KONTEN[bis(2)]),
      ]);
      const korrektur = berechnet.slice(0, 2).map((zeile) => position(zeile.kost1, -bis(zeile.net), KONTEN[bis(2)]));
      const mit = korrekturNachStand(korrektur, { berechnet, gebucht });
      const ohne = korrekturNachStand(ohneKonto(korrektur), { berechnet: ohneKonto(berechnet), gebucht: ohneKonto(gebucht) });
      expect(jeKost1(mit)).toEqual(jeKost1(ohne));
    }
  });
});
