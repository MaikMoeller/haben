import { describe, expect, it } from "vitest";
import { belegPrivat, betrieblichNetto, betrieblichSteuer, hatEntnahme, type Anteilszeile } from "./beleg-anteile.ts";
import { belegAnteile, betrieblicherAnteil, bruttoAnteile, bruttoAnteileGruppe, hatPrivatanteil, privaterAnteil } from "./beleg-anteile.ts";
import { roundHalfAwayFromZero } from "./money.ts";

describe("Anteile eines Belegs", () => {
  it("teilt centgenau in betrieblich und privat, gerundet wie beim Buchen", () => {
    expect(belegAnteile(4_999, 20)).toEqual({ business: 3_999, private: 1_000 });
    expect(belegAnteile(12_345, 19)).toEqual({ business: 9_999, private: 2_346 });
    expect(belegAnteile(10_000, 2.5)).toEqual({ business: 9_750, private: 250 });
    // 25 % von 10 ct sind 2,5 → privater Teil gerundet 3, betrieblich 7 (nicht umgekehrt)
    expect(belegAnteile(10, 25)).toEqual({ business: 7, private: 3 });
    expect(belegAnteile(-1_000, 25)).toEqual({ business: -750, private: -250 });
    for (const [betrag, prozent] of [
      [0, 0],
      [1, 33.33],
      [853, 40],
      [50_000_000, 99.99],
      [-777, 7.5],
    ] as const) {
      const { business, private: privat } = belegAnteile(betrag, prozent);
      expect(business + privat).toBe(betrag);
    }
  });

  it("betrieblicher Teil: ohne Anteil der ganze Betrag, bei 100 % nichts", () => {
    expect(betrieblicherAnteil(4_999, 0)).toBe(4_999);
    expect(betrieblicherAnteil(853, 40)).toBe(512);
    expect(betrieblicherAnteil(1_000, 100)).toBe(0);
    expect(betrieblicherAnteil(-853, 40)).toBe(-512);
    // Der private Teil wird gerundet, der betriebliche ist die Differenz: 33 % von 350 ct sind 115,5 → 116
    // privat, betrieblich 234. Direkt gerundet wären es 234,5 → 235 (Fehler aus #1981).
    expect(betrieblicherAnteil(350, 33)).toBe(234);
    expect(betrieblicherAnteil(10, 25)).toBe(7);
  });

  it("privater Teil: ohne Anteil nichts, sonst die Entnahme", () => {
    expect(privaterAnteil(4_999, 0)).toBe(0);
    expect(privaterAnteil(853, 40)).toBe(341);
    expect(privaterAnteil(1_000, 100)).toBe(1_000);
    expect(privaterAnteil(-853, 40)).toBe(-341);
  });

  it("hatPrivatanteil unterscheidet 0 von jedem gesetzten Wert", () => {
    expect(hatPrivatanteil(0)).toBe(false);
    expect(hatPrivatanteil(null)).toBe(false);
    expect(hatPrivatanteil(undefined)).toBe(false);
    expect(hatPrivatanteil(1)).toBe(true);
    expect(hatPrivatanteil(100)).toBe(true);
  });

  it("liest ein Beleg mit Entnahmezeilen aus den Zeilen statt aus dem Prozentwert (#1975)", () => {
    // Telefon-Beispiel des Issues: Internet 33,60 € netto zu 25 % privat, Telefon 8,53 € netto zu 40 % privat
    const zeilen: Anteilszeile[] = [
      { category: "internet", taxRate: 1900, net: 2_520, tax: 479 },
      { category: "privatentnahme", taxRate: 1900, net: 840, tax: 160 },
      { category: "telefon", taxRate: 1900, net: 512, tax: 97 },
      { category: "privatentnahme", taxRate: 1900, net: 341, tax: 65 },
    ];
    const privat = belegPrivat(0, zeilen);
    expect(privat.entnahme).toEqual([{ rate: 1900, base: 1_181, tax: 225 }]);
    expect(privat.privateShare).toBe(0);
    expect(hatEntnahme(privat)).toBe(true);
    expect(betrieblichNetto(privat, 1900, 4_213)).toBe(3_032);
    expect(betrieblichSteuer(privat, 1900, 801)).toBe(576);
    // eine Teilzahlung trägt ihren Anteil an der Entnahme mit
    expect(betrieblichSteuer(privat, 1900, 400, 801)).toBe(400 - 112);
  });

  it("ohne Entnahmezeilen gilt der Prozentwert am Beleg wie bisher", () => {
    const privat = belegPrivat(25);
    expect(hatEntnahme(privat)).toBe(false);
    expect(betrieblichNetto(privat, 1900, 2_000)).toBe(1_500);
    expect(betrieblichSteuer(privat, 1900, 380)).toBe(285);
    expect(betrieblichSteuer(belegPrivat(100), 1900, 380)).toBe(0);
  });

  it("hatPrivatanteil erkennt auch eine Entnahmezeile ohne Prozentwert am Beleg", () => {
    expect(hatPrivatanteil(0, [])).toBe(false);
    expect(hatPrivatanteil(0, [{ category: "telefon", taxRate: 1900, net: 100, tax: 19 }])).toBe(false);
    expect(hatPrivatanteil(0, [{ category: "privatentnahme", taxRate: 1900, net: 100, tax: 19 }])).toBe(true);
  });
});

describe("bruttoAnteile: Privatanteil vom Brutto (Regel der Steuerberatung, #1975)", () => {
  it("rundet den Anteil am Brutto und den Anteil an der Steuer, das Netto der Entnahme ist der Rest", () => {
    // 34,99 € brutto zu 40 % = 13,996 € → 14,00 €; 5,59 € Steuer zu 40 % = 2,236 € → 2,24 €; netto 11,76 €
    expect(bruttoAnteile({ net: 2_940, tax: 559 }, 40)).toEqual({ business: { net: 1_764, tax: 335 }, private: { net: 1_176, tax: 224 } });
    // 7 %: 1,53 € brutto zu 25 % = 0,3825 € → 0,38 €; 0,10 € Steuer zu 25 % = 2,5 ct → 3 ct; netto 0,35 €. Aus dem Brutto
    // herausgerechnet (0,38 € / 1,07) wären es 2 ct Steuer; Haben teilt die Vorsteuer (§ 15 Abs. 4 UStG)
    expect(bruttoAnteile({ net: 143, tax: 10 }, 25)).toEqual({ business: { net: 108, tax: 7 }, private: { net: 35, tax: 3 } });
  });

  it("lässt die Vorsteuer wie bei Netto und Steuer je für sich gerundet; nur das Netto der Entnahme folgt dem Brutto", () => {
    for (let net = 0; net <= 120; net++) {
      for (let tax = 0; tax <= 25; tax++) {
        for (const prozent of [1, 10, 25, 33, 40, 50, 67, 75, 99]) {
          const { business, private: privat } = bruttoAnteile({ net, tax }, prozent);
          expect(privat.tax).toBe(belegAnteile(tax, prozent).private);
          expect(privat.net + privat.tax).toBe(roundHalfAwayFromZero(((net + tax) * prozent) / 100));
          expect(Math.abs(privat.net - belegAnteile(net, prozent).private)).toBeLessThanOrEqual(1);
          expect(business.net).toBeGreaterThanOrEqual(0);
          expect(privat.net).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("0 % und 100 % lassen nichts übrig", () => {
    expect(bruttoAnteile({ net: 1_000, tax: 190 }, 0)).toEqual({ business: { net: 1_000, tax: 190 }, private: { net: 0, tax: 0 } });
    expect(bruttoAnteile({ net: 1_000, tax: 190 }, 100)).toEqual({ business: { net: 0, tax: 0 }, private: { net: 1_000, tax: 190 } });
  });

  it("ohne Steuer (Fremdwährung ohne Kurs, 0 %) teilt es nur das Netto", () => {
    expect(bruttoAnteile({ net: 2_001, tax: 0 }, 50)).toEqual({ business: { net: 1_000, tax: 0 }, private: { net: 1_001, tax: 0 } });
  });

  it("hängt nicht am Steuersatz: passt die Steuer laut Rechnung nicht zum Satz, teilt es sie trotzdem", () => {
    // 101,00 € brutto mit nur 1,00 € Steuer zu 50 %: 50,50 € privat, davon 0,50 € Steuer
    expect(bruttoAnteile({ net: 10_000, tax: 100 }, 50)).toEqual({ business: { net: 5_000, tax: 50 }, private: { net: 5_000, tax: 50 } });
  });

  it("spiegelt eine Gutschrift und teilt Netto und Steuer mit verschiedenen Vorzeichen je für sich", () => {
    expect(bruttoAnteile({ net: -2_940, tax: -559 }, 40)).toEqual({ business: { net: -1_764, tax: -335 }, private: { net: -1_176, tax: -224 } });
    expect(bruttoAnteile({ net: -1, tax: 0 }, 25)).toEqual({ business: { net: -1, tax: 0 }, private: { net: 0, tax: 0 } });
    expect(bruttoAnteile({ net: 100, tax: -19 }, 25)).toEqual({ business: { net: 75, tax: -14 }, private: { net: 25, tax: -5 } });
  });
});

describe("bruttoAnteileGruppe: Rundung je Steuersatz (#3035)", () => {
  // Generisches Beispiel: 13 Positionen à 77,00 € brutto zu 19 %, zusammen 1.001,00 €; 15 von 80 qm betrieblich = 81,25 % privat
  const abrechnung = Array.from({ length: 13 }, () => 7_700);
  const zeilen = (brutti: readonly number[], prozent = 81.25) =>
    brutti.map((brutto) => {
      const net = roundHalfAwayFromZero((brutto * 10_000) / 11_900);
      return { betrag: { net, tax: brutto - net }, anteil: { prozent } as const };
    });
  const summe = (teile: readonly { private: { net: number; tax: number } }[], feld: "net" | "tax") => teile.reduce((s, t) => s + t.private[feld], 0);
  const genau = (brutto: number, prozent = 81.25) => (brutto * Math.round(prozent * 100)) / 10_000;

  it("rundet den privaten Anteil einmal aus der Summe, nicht je Position", () => {
    const teile = bruttoAnteileGruppe(zeilen(abrechnung));
    // 81,25 % von 1.001,00 € sind 813,31 € brutto. Je Position gerundet wären es 813,28 €: 9 Cent weniger im Netto der
    // Entnahme (683,41 € statt 683,50 €) und 6 Cent mehr Steuer in der Entnahme (6 Cent weniger Vorsteuer), allein weil der Beleg in 13 Zeilen geschnitten ist.
    expect([summe(teile, "net"), summe(teile, "tax")]).toEqual([68_350, 12_981]);
    expect(summe(teile, "net") + summe(teile, "tax")).toBe(81_331);
  });

  it("lässt keine Position mehr als einen Cent daneben", () => {
    const eingabe = zeilen(abrechnung);
    const teile = bruttoAnteileGruppe(eingabe);
    for (const [i, teil] of teile.entries()) {
      const privat = teil.private.net + teil.private.tax;
      expect(Math.abs(privat - genau(abrechnung[i]!))).toBeLessThanOrEqual(1);
      expect(teil.business.net + teil.private.net).toBe(eingabe[i]!.betrag.net);
      expect(teil.business.tax + teil.private.tax).toBe(eingabe[i]!.betrag.tax);
    }
    // 13 Positionen mit genau halbem Cent: 81,25 % von 12,08 € sind 9,815 €. Je Position aufgerundet wären es 9,82 €,
    // über die Summe 9,81 €.
    expect(bruttoAnteileGruppe(zeilen([1_208, 1_208])).map((t) => t.private.net + t.private.tax)).toEqual([982, 981]);
  });

  it("gibt den Rest bei Gleichstand an die betragsmäßig größere Position", () => {
    // 50 % von 1,01 € und 3,03 € sind 50,5 und 151,5 Cent: den halben Cent bekommt die größere Position
    expect(bruttoAnteileGruppe(zeilen([101, 303], 50)).map((t) => t.private.net + t.private.tax)).toEqual([50, 152]);
    // Bei gleichen Beträgen die frühere
    expect(bruttoAnteileGruppe(zeilen([101, 101, 303], 50)).map((t) => t.private.net + t.private.tax)).toEqual([51, 50, 152]);
  });

  it("rundet zwei Anteile im selben Steuersatz je für sich (#3035)", () => {
    // Ein anderer privater Anteil rundet für sich: zwei Telefonzeilen zu 40 % und eine Miete zu 25 %, alle zu 19 %
    // (1.204, 1.204 und 1.202 Cent brutto). Je Zeile sind 40 % bzw. 25 % davon 481,6, 481,6 und 300,5 Cent. Über eine
    // gemeinsame Gruppe summierte Haben 1.263,7 auf 1.264 Cent und gäbe der Miete 300 — ihr Cent wanderte auf das
    // Telefonkonto, obwohl 25 % am Beleg 301 Cent sind.
    const eingabe = [...zeilen([1_204, 1_204], 40), ...zeilen([1_202], 25)];
    const teile = bruttoAnteileGruppe(eingabe);
    // Die Gruppe zu 40 % rundet einmal aus ihrer Summe: 963,2 Cent auf 963, den halben Cent trägt die erste Zeile
    expect(teile.map((t) => t.private.net + t.private.tax)).toEqual([482, 481, 301]);
    // Die Miete trifft genau ihren Prozentsatz am Beleg
    expect(teile[2]!.private).toEqual(bruttoAnteile(eingabe[2]!.betrag, 25).private);
    // Und die Gruppe bleibt unter sich: ihre Summe ist der Anteil ihres Gesamtbetrags
    const summe40 = (feld: "net" | "tax") => teile.slice(0, 2).reduce((s, t) => s + t.private[feld], 0);
    expect({ net: summe40("net"), tax: summe40("tax") }).toEqual(bruttoAnteile({ net: 2_024, tax: 384 }, 40).private);
  });

  it("trifft in der Summe dasselbe wie eine Position mit dem Gesamtbetrag", () => {
    for (const [brutti, prozent] of [
      [[1_208, 1_208, 1_208], 81.25],
      [[101, 303], 50],
      [[7_700, 7_701], 40],
    ] as const) {
      const eingabe = zeilen(brutti, prozent);
      const gesamt = eingabe.reduce((s, z) => ({ net: s.net + z.betrag.net, tax: s.tax + z.betrag.tax }), { net: 0, tax: 0 });
      const teile = bruttoAnteileGruppe(eingabe);
      expect({ net: summe(teile, "net"), tax: summe(teile, "tax") }).toEqual(bruttoAnteile(gesamt, prozent).private);
    }
  });

  it("eine Position bleibt, was bruttoAnteile rechnet", () => {
    for (const betrag of [
      { net: 2_940, tax: 559 },
      { net: 143, tax: 10 },
      { net: 10, tax: 0 },
      { net: 0, tax: 76 },
      { net: 10_000, tax: 100 },
      { net: -2_940, tax: -559 },
      { net: -1, tax: 0 },
      { net: 100, tax: -19 },
    ])
      for (const prozent of [1, 16.15, 25, 40, 81.25, 99, 100]) {
        // −0 und 0 sind derselbe Cent; bruttoAnteile gibt bei einem winzigen negativen Anteil −0 zurück
        const ohneNull = (t: { net: number; tax: number }) => ({ net: t.net + 0, tax: t.tax + 0 });
        const einzeln = bruttoAnteile(betrag, prozent);
        expect(bruttoAnteileGruppe([{ betrag, anteil: { prozent } }])).toEqual([{ business: ohneNull(einzeln.business), private: ohneNull(einzeln.private) }]);
      }
  });

  it("spiegelt eine Gutschrift", () => {
    const gutschrift = bruttoAnteileGruppe(zeilen([1_208, 1_208], 50)).map((t) => t.private);
    const gespiegelt = bruttoAnteileGruppe(zeilen([-1_208, -1_208], 50)).map((t) => t.private);
    expect(gespiegelt).toEqual(gutschrift.map((p) => ({ net: -p.net, tax: -p.tax })));
  });

  it("rechnet gemischte Vorzeichen je Position, statt sie aufzuheben", () => {
    const teile = bruttoAnteileGruppe([
      { betrag: { net: 1_000, tax: 190 }, anteil: { prozent: 50 } },
      { betrag: { net: -1_000, tax: -190 }, anteil: { prozent: 50 } },
    ]);
    expect(teile.map((t) => t.private)).toEqual([
      { net: 500, tax: 95 },
      { net: -500, tax: -95 },
    ]);
  });
});

describe("Satz mit Nachkommastellen rundet kaufmännisch wie ein ganzer (#2623)", () => {
  // 1000 × 16,15 % sind genau 161,5 Cent; als Gleitkommazahl wären es 161,4999…, und der halbe Cent fiele nach unten
  it("10,00 € brutto zu 16,15 % ergeben 1,62 € privat", () => {
    const privat = bruttoAnteile({ net: 840, tax: 160 }, 16.15).private;
    expect(privat.net + privat.tax).toBe(162);
  });

  it("50,00 € zu 1,13 % ergeben 0,57 € privat (genau 0,565 €)", () => {
    expect(belegAnteile(5_000, 1.13).private).toBe(57);
  });

  it("12.000,00 € zu 81,63 % bleiben 9.795,60 € privat", () => {
    expect(belegAnteile(1_200_000, 81.63).private).toBe(979_560);
  });
});
