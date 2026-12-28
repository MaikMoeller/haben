import { describe, expect, it } from "vitest";
import type { BasisPoints } from "./money.ts";
import { type Kost1Betrag, type Kost1JeSatz, kost1Anteile, nachKost1 } from "./steuer-kost1.ts";
import { kost1Ausgleich } from "./steuer-kost1-ausgleich.ts";

const SAETZE: readonly BasisPoints[] = [1900, 700, 0];
const KOST1 = ["PV", "LEHRE", null] as const;

/** Bruttobeträge je Satz und KOST1 als Stand; `ohne` ist die Gruppe ohne Kostenstelle */
const stand = (brutto: Readonly<Record<number, Readonly<Record<string, number>>>>): Kost1JeSatz =>
  new Map(
    SAETZE.filter((rate) => brutto[rate]).map((rate) => [
      rate,
      Object.entries(brutto[rate]!).map(([kost1, betrag]) => {
        const tax = Math.round((betrag * rate) / (10_000 + rate));
        return { kost1: kost1 === "ohne" ? null : kost1, base: betrag - tax, tax };
      }),
    ]),
  );
const brutto = (von: Kost1JeSatz) =>
  Object.fromEntries([...von].map(([rate, teile]) => [rate, Object.fromEntries(teile.map(({ kost1, base, tax }) => [kost1 ?? "ohne", base + tax]))]));
const jeKost1 = (von: Kost1JeSatz, kost1: string | null) =>
  [...von.values()].flat().reduce((summe, teil) => summe + (teil.kost1 === kost1 ? teil.base + teil.tax : 0), 0);
const zu = (von: Kost1JeSatz, rate: BasisPoints, kost1: string | null) =>
  (von.get(rate) ?? []).reduce((summe, teil) => summe + (teil.kost1 === kost1 ? teil.base + teil.tax : 0), 0);

describe("kost1Ausgleich (#4268)", () => {
  it("bleibt leer, solange nicht alles erledigt ist", () => {
    expect(kost1Ausgleich(stand({ 1900: { PV: 11_899 } }), stand({ 1900: { PV: 11_900 } }), stand({ 1900: { PV: 11_900 } })).size).toBe(0);
  });

  it("gibt zu viel Bezahltes, wem es schon zugefallen war, und den Rest, wem zu einem anderen Satz etwas fehlt", () => {
    const entgelt = stand({ 1900: { PV: 119_000 }, 0: { LEHRE: 100_000 } });
    const bezahlt = stand({ 1900: { PV: 79_942 }, 700: { PV: 71_880 }, 0: { LEHRE: 67_178 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { PV: 79_942 },
      700: { PV: 39_058, LEHRE: 32_822 },
      0: { LEHRE: 67_178 },
    });
  });

  it("lässt einem Nachlass seinen Satz, auch wenn seiner Kostenstelle zu einem anderen etwas fehlt", () => {
    const entgelt = stand({ 1900: { ohne: 119_000, PV: -35_700 }, 0: { PV: 100_000 } });
    const bezahlt = stand({ 1900: { ohne: 112_437, PV: -33_731 }, 700: { PV: 10_110 }, 0: { PV: 94_484 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { ohne: 114_406, PV: -35_700 },
      700: { ohne: 4_594, PV: 5_516 },
      0: { PV: 94_484 },
    });
  });

  it("teilt nach der Rechnung, wenn kein Entgelt bleibt", () => {
    const rechnung = stand({ 1900: { PV: 30_000, LEHRE: 10_000 } });
    const ergebnis = kost1Ausgleich(stand({ 1900: { PV: 4_000 }, 700: { PV: -4_000 } }), new Map(), rechnung);
    expect(brutto(ergebnis)).toEqual({ 1900: { PV: 3_000, LEHRE: 1_000 }, 700: { PV: -3_000, LEHRE: -1_000 } });
  });

  it("lässt zuerst abgeben, wem zu einem anderen Satz schon mehr zugefallen ist", () => {
    const entgelt = stand({ 700: { PV: 10_000, LEHRE: 10_000 } });
    const bezahlt = stand({ 1900: { PV: 10_000 }, 700: { PV: 5_000, LEHRE: 5_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { PV: 10_000 }, 700: { LEHRE: 10_000 } });
  });

  it("lässt jeder von zwei zu viel bezahlten Sätzen den, der ihr zugefallen ist", () => {
    const entgelt = stand({ 0: { PV: 10_000, LEHRE: 10_000 } });
    const bezahlt = stand({ 1900: { PV: 10_000 }, 700: { LEHRE: 10_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { PV: 10_000 }, 700: { LEHRE: 10_000 } });
  });

  it("behält einer Kostenstelle vor, was zu einem Satz nur sie abgeben kann", () => {
    // Zu 0 % hat nur „PV“ berechnet: Ihre 50,00 € zu 7 % gleichen das aus, zu 19 % gibt „LEHRE“ ab
    const entgelt = stand({ 1900: { PV: 10_000, LEHRE: 10_000 }, 0: { PV: 10_000 } });
    const bezahlt = stand({ 1900: { PV: 7_500, LEHRE: 7_500 }, 700: { PV: 5_000, LEHRE: 5_000 }, 0: { PV: 5_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { PV: 10_000, LEHRE: 5_000 },
      700: { PV: 5_000, LEHRE: 5_000 },
      0: { PV: 5_000 },
    });
  });

  it("zählt, was zu einem Satz schon abgegeben ist, beim nächsten nicht noch einmal", () => {
    const entgelt = stand({ 1900: { PV: 10_000, ohne: 10_000 }, 0: { PV: 10_000, LEHRE: 10_000 } });
    const bezahlt = stand({ 1900: { PV: 7_000, ohne: 7_000 }, 700: { PV: 6_000, LEHRE: 4_000 }, 0: { PV: 8_000, LEHRE: 8_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { PV: 4_000, ohne: 10_000 },
      700: { PV: 6_000, LEHRE: 4_000 },
      0: { PV: 10_000, LEHRE: 6_000 },
    });
  });

  it("behält auch vor, was zu einem Satz nur zum Teil von ihr kommen muss", () => {
    // Zu 0 % fehlen 557,45 €, „PV“ kann davon 100,00 € abgeben, „LEHRE“ gibt also 457,45 € ab. Von ihren 483,77 € zu 7 % bleiben für die 19 % 26,32 €
    const entgelt = stand({ 1900: { PV: 59_500, LEHRE: 59_500 }, 0: { PV: 10_000, LEHRE: 100_000 } });
    const bezahlt = stand({ 1900: { PV: 26_901, LEHRE: 26_901 }, 700: { PV: 72_566, LEHRE: 48_377 }, 0: { PV: 9_043, LEHRE: 45_212 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { LEHRE: 53_802 },
      700: { PV: 69_500, LEHRE: 51_443 },
      0: { LEHRE: 54_255 },
    });
  });

  it("lässt behalten, wer es tauschen kann, wenn einer dritten zu dem Satz etwas fehlt", () => {
    // Zu 7 % sind 100,00 € zu viel: 120,00 € bei „PV“, 80,00 € bei „LEHRE“, ohne Kostenstelle fehlen 100,00 €. „LEHRE“ kann nur 20,00 € tauschen
    const entgelt = stand({ 1900: { LEHRE: 2_000, ohne: 10_000 }, 700: { ohne: 10_000 }, 0: { PV: 20_000 } });
    const bezahlt = stand({ 1900: { LEHRE: 1_000, ohne: 9_000 }, 700: { PV: 12_000, LEHRE: 8_000 }, 0: { PV: 12_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({
      1900: { ohne: 10_000 },
      700: { PV: 8_000, LEHRE: 2_000, ohne: 10_000 },
      0: { PV: 12_000 },
    });
  });

  it("lässt eine Erstattung bei ihrer Kostenstelle, auch wenn sie zu dem Satz mehr ausmacht als ihr Entgelt", () => {
    // Jede hat brutto ihr Entgelt. „PV“ hat zu 7 % 535,00 €, es fehlen ihr dort aber 1.070,00 €, die sie zu 19 % hat
    const entgelt = stand({ 700: { PV: 53_500, LEHRE: 107_000 } });
    const bezahlt = stand({ 1900: { PV: 107_000, LEHRE: 5_681 }, 700: { PV: -53_500, LEHRE: 101_319 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual(brutto(bezahlt));
    // Auch wenn sie zu dem Satz nichts mehr hat, solange ihr zu einem anderen etwas bleibt
    const ohneNull = stand({ 1900: { PV: 119_000 }, 700: { LEHRE: 107_000 } });
    const erstattet = stand({ 1900: { PV: 119_000, LEHRE: 53_561 }, 700: { LEHRE: 103_439 }, 0: { LEHRE: -50_000 } });
    expect(brutto(kost1Ausgleich(erstattet, ohneNull, ohneNull))).toEqual(brutto(erstattet));
  });

  it("gibt einer Kostenstelle, die kein Entgelt mehr hat, nichts", () => {
    const entgelt = stand({ 1900: { PV: 119_000 } });
    const bezahlt = stand({ 1900: { PV: 119_000, LEHRE: 10_700 }, 700: { LEHRE: -10_700 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { PV: 129_700 }, 700: { PV: -10_700 } });
  });

  it("teilt, was zu einem Satz über das Entgelt hinaus erstattet ist und niemand tauschen kann, nach dem Entgelt dort", () => {
    // Zu 19 % sind 600,00 € zu viel (319,00 € „PV“, 281,00 € „LEHRE“), zu 7 % fehlen „PV“ 100,00 € und „LEHRE“ 500,00 €. Sie tauschen 100,00 € und
    // 281,00 €, der Rest von 219,00 € teilt sich zu gleichen Teilen
    const beide = stand({ 1900: { PV: 10_000, LEHRE: 10_000 }, 700: { PV: 10_000, LEHRE: 10_000 } });
    const ueberzahlt = stand({ 1900: { PV: 41_900, LEHRE: 38_100 }, 700: { LEHRE: -40_000 } });
    expect(brutto(kost1Ausgleich(ueberzahlt, beide, beide))).toEqual({ 1900: { PV: 30_950, LEHRE: 49_050 }, 700: { PV: -10_950, LEHRE: -29_050 } });
    const nurLehre = stand({ 1900: { PV: 10_000 }, 700: { LEHRE: 10_000 } });
    const erstattet = stand({ 1900: { PV: 40_000 }, 700: { LEHRE: -20_000 } });
    expect(brutto(kost1Ausgleich(erstattet, nurLehre, nurLehre))).toEqual({ 1900: { PV: 10_000, LEHRE: 30_000 }, 700: { LEHRE: -20_000 } });
  });

  it("lässt einen Satz, der für sich aufgeht, unberührt, auch wenn ein anderer ohne Zahlung sich in sich aufhebt", () => {
    const entgelt = stand({ 1900: { PV: 119_000 }, 700: { PV: 107_000, LEHRE: -107_000 } });
    const bezahlt = stand({ 1900: { PV: 100_000, LEHRE: 19_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { PV: 119_000 } });
  });

  it("bringt einen Nachlass, der zu seinem Satz nicht bezahlt ist, zum höchsten der Sätze, die nicht aufgehen", () => {
    // Zu 7 % ist nichts bezahlt; „LEHRE“ hat zu den beiden anderen nichts, ihre −50,00 € stehen darum bei den 0 %, zu denen am meisten bezahlt ist
    const entgelt = stand({ 1900: { PV: 10_000 }, 700: { LEHRE: -5_000 }, 0: { PV: 90_000 } });
    const bezahlt = stand({ 1900: { PV: 9_000 }, 0: { PV: 86_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { PV: 9_000 }, 0: { PV: 91_000, LEHRE: -5_000 } });
  });

  it("zieht einen Nachlass, der zu seinem Satz nicht bezahlt ist, dort ab, wo seine Kostenstelle etwas hat", () => {
    // „LEHRE“ hat nur zu 19 % etwas, dort sind auch 40,00 € zu viel bezahlt: 100,00 € − 50,00 €. „PV“ fehlen zu 0 % 90,00 €, die bekommt sie zu 19 %
    const entgelt = stand({ 1900: { LEHRE: 10_000 }, 700: { LEHRE: -5_000 }, 0: { PV: 90_000 } });
    const bezahlt = stand({ 1900: { LEHRE: 14_000 }, 0: { PV: 81_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { LEHRE: 5_000, PV: 9_000 }, 0: { PV: 81_000 } });
  });

  it("nimmt für einen solchen Nachlass nichts aus einem Satz, der für sich aufgeht", () => {
    const entgelt = stand({ 1900: { LEHRE: 50_000 }, 700: { LEHRE: -5_000 }, 0: { PV: 30_000 } });
    const bezahlt = stand({ 1900: { LEHRE: 50_000 }, 0: { PV: 25_000 } });
    expect(brutto(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual({ 1900: { LEHRE: 50_000 }, 0: { PV: 30_000, LEHRE: -5_000 } });
  });

  it("behält Entgelt und Steuer eines Satzes, die sich durch Rundung aufheben", () => {
    const entgelt = stand({ 1900: { PV: 11_900 } });
    const bezahlt: Kost1JeSatz = new Map([...entgelt, [700, [{ kost1: "PV", base: 1, tax: -1 }]]]);
    expect(kost1Anteile(kost1Ausgleich(bezahlt, entgelt, entgelt))).toEqual(kost1Anteile(bezahlt));
  });

  /** Zufälliges Entgelt und Bezahltes; zu `unbezahlt` ist nichts bezahlt, das steckt dann in den anderen Sätzen */
  const zufallsstand = (zufall: (n: number) => number, unbezahlt?: BasisPoints) => {
    const alsStand = (jeSatz: readonly (readonly Kost1Betrag[])[]) =>
      stand(Object.fromEntries(SAETZE.map((rate, i) => [rate, Object.fromEntries(jeSatz[i]!.map(({ kost1, betrag }) => [kost1 ?? "ohne", betrag]))])));
    const berechnet = SAETZE.map(() => KOST1.map((kost1) => ({ kost1, betrag: zufall(3) ? (zufall(5) ? zufall(200_000) : -zufall(20_000)) : 0 })));
    const summen = berechnet.map((betraege) => betraege.reduce((summe, { betrag }) => summe + betrag, 0));
    const verschoben = [zufall(80_000) - 40_000, zufall(80_000) - 40_000];
    const jeSatz = SAETZE.map((_, i) => summen[i]! + (verschoben[i] ?? -verschoben[0]! - verschoben[1]!));
    const frei = SAETZE.indexOf(unbezahlt ?? SAETZE[0]!);
    const gezahlt = unbezahlt === undefined ? jeSatz : jeSatz.map((betrag, i) => (i === frei ? 0 : betrag + (i === (frei + 1) % 3 ? jeSatz[frei]! : 0)));
    const verteilt = gezahlt.map((betrag) =>
      nachKost1(
        betrag,
        KOST1.map((kost1) => ({ kost1, betrag: 1 + zufall(9) })),
      ),
    );
    return { entgelt: alsStand(berechnet), bezahlt: alsStand(verteilt), zuViel: gezahlt.map((betrag, i) => betrag - summen[i]!) };
  };

  it("Zufallsstände: Je Satz bleibt das Bezahlte, jede Kostenstelle hat brutto ihr Entgelt mit der Steuer ihres Satzes, und kein Satz weicht mehr ab als nötig", () => {
    const zufall = zufallsfolge(4268);
    for (const _ of Array(3_000).keys()) {
      const { entgelt, bezahlt, zuViel } = zufallsstand(zufall);
      const ergebnis = kost1Ausgleich(bezahlt, entgelt, entgelt);
      expect(kost1Anteile(ergebnis)).toEqual(kost1Anteile(bezahlt));
      const umgekehrt = (von: Kost1JeSatz): Kost1JeSatz => new Map([...von].toReversed());
      expect(brutto(kost1Ausgleich(umgekehrt(bezahlt), umgekehrt(entgelt), entgelt))).toEqual(brutto(ergebnis));
      for (const [rate, teile] of ergebnis)
        for (const { base, tax } of teile) expect(Math.abs(tax - ((base + tax) * rate) / (10_000 + rate))).toBeLessThanOrEqual(3);
      for (const kost1 of KOST1) expect(jeKost1(ergebnis, kost1)).toBe(jeKost1(entgelt, kost1));
      for (const [i, rate] of SAETZE.entries()) {
        const abweichung = KOST1.reduce((summe, kost1) => summe + Math.abs(zu(ergebnis, rate, kost1) - zu(entgelt, rate, kost1)), 0);
        expect(abweichung).toBe(Math.abs(zuViel[i]!));
      }
    }
  });

  /*
   * Behalten kann eine Kostenstelle zu einem Satz höchstens, was ihr über ihr Entgelt zugefallen ist, und nur, soweit sie dafür zu einem
   * anderen etwas abgibt: ihr Entgelt dort oder, hat sie überhaupt noch Entgelt, was ihr dort fehlt. Zusammen ist das nie mehr als eine Grenze, die die Kostenstellen in zwei Gruppen teilt (größter Fluss, kleinster
   * Schnitt): Die kleinste davon muss erreicht sein. Noch einmal ausgeglichen ändert sich nichts.
   */
  it("Zufallsstände: Wem etwas zugefallen ist, behält zusammen so viel wie möglich, und ein zweiter Ausgleich ändert nichts", () => {
    const zufall = zufallsfolge(9);
    const gruppen = [0, 1, 2, 3, 4, 5, 6, 7].map((maske) => KOST1.map((_, i) => (maske & (1 << i)) !== 0));
    for (const _ of Array(3_000).keys()) {
      const { entgelt, bezahlt, zuViel } = zufallsstand(zufall);
      const ergebnis = kost1Ausgleich(bezahlt, entgelt, entgelt);
      const ueber = (von: Kost1JeSatz, rate: BasisPoints, kost1: string | null) => Math.max(0, zu(von, rate, kost1) - zu(entgelt, rate, kost1));
      const grenze = (gruppe: readonly boolean[]) =>
        SAETZE.reduce((summe, rate, i) => {
          const satz = zuViel[i]!;
          const teile = KOST1.map((kost1, k) => {
            if (satz > 0) return gruppe[k] ? ueber(bezahlt, rate, kost1) : 0;
            const fehlt = jeKost1(entgelt, kost1) > 0 ? zu(entgelt, rate, kost1) - zu(bezahlt, rate, kost1) : 0;
            return gruppe[k] ? 0 : Math.max(0, zu(entgelt, rate, kost1), fehlt);
          });
          return summe + Math.min(Math.abs(satz), teile[0]! + teile[1]! + teile[2]!);
        }, 0);
      const behaelt = SAETZE.flatMap((rate, i) =>
        zuViel[i]! > 0 ? KOST1.map((kost1) => Math.min(ueber(ergebnis, rate, kost1), ueber(bezahlt, rate, kost1))) : [],
      ).reduce((summe, betrag) => summe + betrag, 0);
      expect(behaelt).toBeGreaterThanOrEqual(Math.min(...gruppen.map(grenze)));
      if (KOST1.every((kost1) => jeKost1(entgelt, kost1) > 0)) expect(brutto(kost1Ausgleich(ergebnis, entgelt, entgelt))).toEqual(brutto(ergebnis));
      // Was zu einem Satz über das Entgelt hinaus erstattet ist und niemand tauschen kann, teilt sich nach dem Entgelt; nur dann ist es mehr
      const ueberErstattet = SAETZE.some((rate, i) => -zuViel[i]! > KOST1.reduce((summe, kost1) => summe + Math.max(0, zu(entgelt, rate, kost1)), 0));
      if (ueberErstattet) continue;
      expect(behaelt).toBe(Math.min(...gruppen.map(grenze)));
      expect(brutto(kost1Ausgleich(ergebnis, entgelt, entgelt))).toEqual(brutto(ergebnis));
    }
  });

  it("Zufallsstände: Zu einem Satz ohne Zahlung bleibt nichts stehen, und jede Kostenstelle hat trotzdem brutto ihr Entgelt", () => {
    const zufall = zufallsfolge(3);
    for (const i of Array(3_000).keys()) {
      const unbezahlt = SAETZE[i % 3]!;
      const { entgelt, bezahlt } = zufallsstand(zufall, unbezahlt);
      const ergebnis = kost1Ausgleich(bezahlt, entgelt, entgelt);
      expect(ergebnis.get(unbezahlt) ?? []).toEqual([]);
      for (const kost1 of KOST1) expect(jeKost1(ergebnis, kost1)).toBe(jeKost1(entgelt, kost1));
    }
  });
});

function zufallsfolge(start: number) {
  const folge = { wert: start };
  return (n: number) => {
    folge.wert = (folge.wert * 48_271) % 2_147_483_647;
    return folge.wert % n;
  };
}
