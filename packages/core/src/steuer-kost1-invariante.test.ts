import { describe, expect, it } from "vitest";
import { kategoriePosting } from "./direkt-kategorie.ts";
import { allocateSplitTax, documentSplitPosting, splitIssues, type DocumentSplitLine } from "./document-split.ts";
import { totalsFromTaxes, type InvoiceTotals } from "./invoice.ts";
import { invoiceRevenueShares } from "./invoice-revenue.ts";
import { roundHalfAwayFromZero, type BasisPoints } from "./money.ts";
import {
  documentPosting,
  invoicePosting,
  PRIVATENTNAHME,
  REVERSE_CHARGE_IN,
  type ExpenseCategory,
  type Kontenrahmen,
  type PostingLine,
  type ReverseChargeIn,
  type SelfAssessedTax,
} from "./posting.ts";
import { istSteuerkonto } from "./steuerkonten.ts";
import { nachKost1 } from "./steuer-kost1.ts";

/*
 * Invarianten der Teilung von Steuerzeilen nach KOST1 (#484) über viele erzeugte Fälle mit festem Seed (ohne zusätzliche
 * Abhängigkeit): Die Buchung mit KOST1, je (Konto, Steuerschlüssel) über Soll, Haben und Bemessungsgrundlage aufsummiert,
 * ist die Buchung desselben Falls ohne jede KOST. Haben alle Positionen eines Satzes dasselbe Vorzeichen, hat auch kein Teil der Steuer ein anderes;
 * bei gemischten Vorzeichen (Gutschriftzeile) zählen nur die exakte Summe und der Anteil je KOST1. KOST2 steht nie an einer Steuerzeile.
 */

/** mulberry32: kleiner deterministischer Zufallsgenerator */
function zufall(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const ganz = (von: number, bis: number) => von + Math.floor(next() * (bis - von + 1));
  const wahl = <T>(liste: readonly T[]): T => liste[ganz(0, liste.length - 1)]!;
  return { next, ganz, wahl };
}
type Zufall = ReturnType<typeof zufall>;

/** Beträge, die Rundungsreste erzeugen: Cent-Werte, Drittel, gleiche Beträge, große Beträge */
function betrag(z: Zufall): number {
  const muster = z.ganz(0, 5);
  if (muster === 0) return 1;
  if (muster === 1) return z.wahl([3_333, 3_334, 1, 33_333]);
  if (muster === 2) return z.ganz(1, 100);
  if (muster === 3) return z.ganz(100, 100_000);
  return z.ganz(1, 5_000_000);
}

const KOST1_POOL = [null, "A", "B", "C", "D"] as const;
const kost1Gruppen = (z: Zufall) => {
  const n = z.ganz(1, 5);
  const pool = [...KOST1_POOL].sort(() => z.next() - 0.5);
  return pool.slice(0, n);
};

const steuerVon = (base: number, rate: BasisPoints) => roundHalfAwayFromZero((base * rate) / 10_000);

type Summe = [debit: number, credit: number, basis: number];
/** Je (Konto, Steuerschlüssel) Soll, Haben und Bemessungsgrundlage, ohne Zeilen, die sich auf 0 aufheben */
function aggregiere(zeilen: readonly PostingLine[]): Map<string, Summe> {
  const summen = new Map<string, Summe>();
  for (const l of zeilen) {
    const key = `${l.account}|${l.taxCode}`;
    const s = summen.get(key) ?? [0, 0, 0];
    summen.set(key, [s[0] + l.debit, s[1] + l.credit, s[2] + (l.basis ?? 0)]);
  }
  return summen;
}

const nurSteuer = (kr: Kontenrahmen, zeilen: readonly PostingLine[]) => zeilen.filter((l) => istSteuerkonto(kr, l.account));

/** Gemeinsame Prüfung: aggregiert gleich, bei durchweg gleichem Vorzeichen auch das der Teile, KOST2 nie an der Steuer */
function pruefeGegenueberAlt(kr: Kontenrahmen, neu: readonly PostingLine[], alt: readonly PostingLine[], fall: string, gemischt = false) {
  // Gemischte Vorzeichen: Teile stehen auf beiden Seiten, verglichen wird der Saldo je Konto und Schlüssel
  const saldo = (zeilen: readonly PostingLine[]) => new Map([...aggregiere(zeilen)].map(([k, [d, c, b]]) => [k, [Math.max(d - c, 0), Math.max(c - d, 0), b]]));
  expect(gemischt ? saldo(neu) : aggregiere(neu), fall).toEqual(gemischt ? saldo(alt) : aggregiere(alt));
  const alteSteuer = aggregiere(nurSteuer(kr, alt));
  if (gemischt)
    return void expect(
      nurSteuer(kr, neu).every((l) => !l.kost2),
      `${fall}: KOST2 an Steuer`,
    ).toBe(true);
  for (const teil of nurSteuer(kr, neu)) {
    expect(teil.kost2 ?? null, `${fall}: KOST2 an Steuer`).toBeNull();
    const netto = (alteSteuer.get(`${teil.account}|${teil.taxCode}`) ?? [0, 0, 0]).slice(0, 2);
    const vorzeichen = Math.sign(netto[1]! - netto[0]!);
    if (vorzeichen !== 0) expect(Math.sign(teil.credit - teil.debit) * vorzeichen, `${fall}: Vorzeichen`).toBeGreaterThanOrEqual(0);
  }
}

const FAELLE = 300;

describe.each(["SKR03", "SKR04"] as const)("gemischte Vorzeichen innerhalb eines Satzes (%s)", (kr) => {
  it.each(["ist", "soll"] as const)("Rechnung, %s: Summe exakt, die Steuer je KOST1 folgt den eigenen Positionen", (versteuerung) => {
    const z = zufall(kr === "SKR03" ? 21 : 22);
    for (let i = 0; i < FAELLE; i++) {
      const gruppen = [null, "A", "B", "C"].slice(0, z.ganz(3, 4));
      const positionen = Array.from({ length: z.ganz(3, 6) }, () => ({
        taxRate: 1900 as const,
        net: (z.next() < 0.35 ? -1 : 1) * betrag(z),
        kost1: z.wahl(gruppen),
      }));
      const base = positionen.reduce((s, p) => s + p.net, 0);
      if (base === 0) continue;
      const totals = totalsFromTaxes([{ rate: 1900, base, tax: steuerVon(base, 1900) }]);
      const fall = `gemischt ${kr} ${versteuerung} #${i} ${JSON.stringify(positionen)}`;
      const neu = invoicePosting(totals, kr, versteuerung, "regulaer", false, positionen);
      const alt = invoicePosting(
        totals,
        kr,
        versteuerung,
        "regulaer",
        false,
        positionen.map(({ taxRate, net }) => ({ taxRate, net })),
      );
      pruefeGegenueberAlt(kr, neu, alt, fall, true);
      const erwartet = new Map<string | null, number>();
      for (const t of nachKost1(
        totals.taxes[0]!.tax,
        invoiceRevenueShares(positionen, totals.taxes)
          .get(1900)!
          .map((t) => ({ kost1: t.kost1 ?? null, betrag: t.betrag })),
      ))
        if (t.betrag !== 0) erwartet.set(t.kost1, t.betrag);
      const tatsaechlich = new Map<string | null, number>();
      for (const l of nurSteuer(kr, neu).filter((l) => l.taxCode === "USt19")) {
        const summe = (tatsaechlich.get(l.kost1 ?? null) ?? 0) + l.credit - l.debit;
        if (summe === 0) tatsaechlich.delete(l.kost1 ?? null);
        else tatsaechlich.set(l.kost1 ?? null, summe);
      }
      expect(tatsaechlich, fall).toEqual(erwartet);
    }
  });
});

describe.each(["SKR03", "SKR04"] as const)("Invarianten der KOST1-Teilung (%s)", (kr) => {
  describe.each(["ist", "soll"] as const)("Rechnung, %s", (versteuerung) => {
    it("teilt die Steuer je Satz nach den Erlösen je KOST1, Summe und Konten wie ohne KOST", () => {
      const z = zufall(kr === "SKR03" ? 11 : 12);
      for (let i = 0; i < FAELLE; i++) {
        const vorzeichen = z.next() < 0.25 ? -1 : 1;
        const gruppen = kost1Gruppen(z);
        const saetze: BasisPoints[] = z.next() < 0.5 ? [1900, 700, 0] : [z.wahl([1900, 700, 0])];
        const positionen = saetze.flatMap((taxRate) =>
          Array.from({ length: z.ganz(1, 5) }, () => ({ taxRate, net: vorzeichen * betrag(z), kost1: z.wahl(gruppen), kost2: z.next() < 0.3 ? "X" : null })),
        );
        const rows = saetze.map((rate) => {
          const summe = positionen.filter((p) => p.taxRate === rate).reduce((s, p) => s + p.net, 0);
          // Rabatt: ein Teil des Positionsnetto fällt weg, das Vorzeichen bleibt
          const rabatt = z.next() < 0.3 ? vorzeichen * z.ganz(0, Math.floor(Math.abs(summe) / 3)) : 0;
          const base = summe - rabatt;
          return { rate, base, tax: steuerVon(base, rate) };
        });
        const totals = totalsFromTaxes(rows);
        const fall = `Rechnung ${kr} ${versteuerung} #${i} ${JSON.stringify({ rows, positionen })}`;
        const neu = invoicePosting(totals, kr, versteuerung, "regulaer", false, positionen);
        const ohne = positionen.map(({ taxRate, net }) => ({ taxRate, net }));
        const alt = invoicePosting(totals, kr, versteuerung, "regulaer", false, ohne);
        pruefeGegenueberAlt(kr, neu, alt, fall);

        // Je Satz: die Steuer je KOST1 folgt den Erlösen; ein Teil weicht höchstens einen Cent vom Verhältnis ab
        const erloese = invoiceRevenueShares(positionen, totals.taxes);
        for (const { rate, tax } of totals.taxes) {
          if (rate === 0 || tax === 0) continue;
          const teile = erloese.get(rate)!;
          const erwartet = new Map(
            nachKost1(
              tax,
              teile.map((t) => ({ kost1: t.kost1 ?? null, betrag: t.betrag })),
            )
              .filter((t) => t.betrag !== 0)
              .map((t) => [t.kost1, t.betrag]),
          );
          const gesamt = teile.reduce((s, t) => s + t.betrag, 0);
          const tatsaechlich = new Map<string | null, number>();
          for (const l of nurSteuer(kr, neu).filter((l) => l.taxCode === (rate === 1900 ? "USt19" : "USt7"))) {
            tatsaechlich.set(l.kost1 ?? null, (tatsaechlich.get(l.kost1 ?? null) ?? 0) + l.credit - l.debit);
          }
          expect(tatsaechlich, fall).toEqual(erwartet);
          expect(
            [...tatsaechlich.values()].reduce((s, b) => s + b, 0),
            fall,
          ).toBe(tax);
          if (gesamt !== 0) {
            const anteile = new Map<string | null, number>();
            for (const t of teile) anteile.set(t.kost1 ?? null, (anteile.get(t.kost1 ?? null) ?? 0) + t.betrag);
            for (const [kost1, teil] of tatsaechlich) expect(Math.abs(teil - (tax * (anteile.get(kost1) ?? 0)) / gesamt), fall).toBeLessThanOrEqual(1);
          }
        }
      }
    });
  });

  it("Beleg mit einer Kontierung: die Steuerzeilen tragen die KOST1, sonst alles wie ohne KOST", () => {
    const z = zufall(kr === "SKR03" ? 21 : 22);
    let gebucht = 0;
    for (let i = 0; i < FAELLE; i++) {
      const vorzeichen = z.next() < 0.3 ? -1 : 1;
      const rc: SelfAssessedTax | null = z.next() < 0.4 ? z.wahl(["eu", "bau", "drittland", "ig_erwerb"] as const) : null;
      const saetze: BasisPoints[] = rc ? z.wahl([[1900], [700], [1900, 700]]) : z.next() < 0.5 ? [1900, 700, 0] : [z.wahl([1900, 700, 0])];
      const rows = saetze.map((rate) => {
        const base = vorzeichen * betrag(z);
        return { rate, base, tax: steuerVon(base, rate) };
      });
      const totals = totalsFromTaxes(rows);
      if (rc) totals.gross = totals.net;
      const erstattet = !rc && vorzeichen < 0 && z.next() < 0.4;
      const parken = z.next() < 0.3 && (!rc || rc === "eu");
      const privat = z.next() < 0.3 ? z.wahl([10, 25, 50, 81.63]) : 0;
      const abzug = z.wahl<boolean | BasisPoints>([true, true, false, 5000]);
      const kost = { kost1: "K1", ...(z.next() < 0.5 ? { kost2: "X" } : {}) };
      const aufruf = (kostenstellen: Pick<PostingLine, "kost1" | "kost2">) =>
        documentPosting(totals, "software", kr, "einzelunternehmen", "bank", abzug, undefined, privat, rc, erstattet, parken, kostenstellen);
      const fall = `Beleg ${kr} #${i} ${JSON.stringify({ rows, rc, erstattet, parken, privat, abzug })}`;
      let alt: PostingLine[];
      try {
        alt = aufruf({});
      } catch {
        continue;
      }
      gebucht++;
      const neu = aufruf(kost);
      pruefeGegenueberAlt(kr, neu, alt, fall);
      for (const l of nurSteuer(kr, neu)) expect(l.kost1, fall).toBe("K1");
      expect(nurSteuer(kr, neu).length, fall).toBe(nurSteuer(kr, alt).length);
    }
    expect(gebucht).toBeGreaterThan(FAELLE / 2);
  });

  it("aufgeteilter Beleg: Steuer je KOST1 aus den Zeilen, Summe und Konten wie ohne KOST", () => {
    const z = zufall(kr === "SKR03" ? 31 : 32);
    let gebucht = 0;
    for (let i = 0; i < FAELLE; i++) {
      const vorzeichen = z.next() < 0.3 ? -1 : 1;
      const rc: ReverseChargeIn | null = z.next() < 0.3 ? z.wahl(["eu", "bau", "drittland"] as const) : null;
      const sorten: BasisPoints[] = rc ? [1900, 700] : [1900, 700, 0];
      const gruppen = kost1Gruppen(z);
      const mitEntnahme = z.next() < 0.3;
      const lines: DocumentSplitLine[] = Array.from({ length: z.ganz(2, 6) }, () => ({
        category: (mitEntnahme && z.next() < 0.3 ? PRIVATENTNAHME : z.wahl(["software", "buero", "kfzBetrieb", "wareneinkauf"])) as ExpenseCategory,
        taxRate: z.wahl(sorten),
        net: vorzeichen * betrag(z),
        kost1: z.wahl(gruppen),
        kost2: z.next() < 0.3 ? "X" : null,
      }));
      const amounts = sorten.flatMap((rate) => {
        const net = lines.filter((l) => l.taxRate === rate).reduce((s, l) => s + l.net, 0);
        return net === 0 ? [] : [{ taxRate: rate, net, tax: steuerVon(net, rate) }];
      });
      const totals: InvoiceTotals = totalsFromTaxes(amounts.map(({ taxRate, net, tax }) => ({ rate: taxRate, base: net, tax })));
      if (rc) totals.gross = totals.net;
      const zugeteilt = allocateSplitTax(lines, amounts);
      if (splitIssues(zugeteilt, amounts).filter((t) => !t.includes("mindestens zwei Zeilen")).length > 0) continue;
      const erstattet = !rc && vorzeichen < 0 && z.next() < 0.4;
      const parken = z.next() < 0.3 && (!rc || rc === "eu");
      const abzug = z.wahl<boolean | BasisPoints>([true, true, false, 5000]);
      const aufruf = (zeilen: typeof zugeteilt) => documentSplitPosting(totals, zeilen, kr, "einzelunternehmen", "bank", abzug, rc, erstattet, parken);
      const fall = `Aufteilung ${kr} #${i} ${JSON.stringify({ amounts, lines: zugeteilt, rc, erstattet, parken, abzug })}`;
      let alt: PostingLine[];
      try {
        alt = aufruf(zugeteilt.map(({ kost1: _a, kost2: _b, ...rest }) => rest));
      } catch {
        continue;
      }
      gebucht++;
      const neu = aufruf(zugeteilt);
      pruefeGegenueberAlt(kr, neu, alt, fall);

      // Selbst geschuldete Steuer: je KOST1 die Summe von line.tax über alle Zeilen des Satzes (auch der Entnahmen)
      if (rc) {
        for (const { rate, tax } of totals.taxes) {
          const erwartet = new Map<string | null, number>();
          for (const l of zugeteilt.filter((l) => l.taxRate === rate)) erwartet.set(l.kost1 ?? null, (erwartet.get(l.kost1 ?? null) ?? 0) + l.tax);
          const rest = tax - [...erwartet.values()].reduce((s, b) => s + b, 0);
          if (rest !== 0) erwartet.set(null, (erwartet.get(null) ?? 0) + rest);
          const code = REVERSE_CHARGE_IN[rc].code;
          const tatsaechlich = new Map<string | null, number>();
          for (const l of neu.filter((l) => l.taxCode === code && istSteuerkonto(kr, l.account) && Math.sign(l.credit - l.debit) !== 0)) {
            if (l.credit - l.debit === 0) continue;
            tatsaechlich.set(l.kost1 ?? null, (tatsaechlich.get(l.kost1 ?? null) ?? 0) + Math.abs(l.credit - l.debit));
          }
          const gesamt = new Map([...erwartet].filter(([, b]) => b !== 0).map(([k, b]) => [k, Math.abs(b)]));
          if (totals.taxes.length === 1) expect(tatsaechlich, fall).toEqual(gesamt);
        }
      }
      // Ohne Entnahme, mit vollem Abzug und ohne § 13b: je KOST1 die Vorsteuer der Zeilen
      if (!rc && !mitEntnahme && abzug === true) {
        const erwartet = new Map<string | null, number>();
        for (const l of zugeteilt) erwartet.set(l.kost1 ?? null, (erwartet.get(l.kost1 ?? null) ?? 0) + l.tax);
        const tatsaechlich = new Map<string | null, number>();
        for (const l of nurSteuer(kr, neu)) tatsaechlich.set(l.kost1 ?? null, (tatsaechlich.get(l.kost1 ?? null) ?? 0) + l.debit - l.credit);
        expect(new Map([...tatsaechlich].filter(([, b]) => b !== 0)), fall).toEqual(new Map([...erwartet].filter(([, b]) => b !== 0)));
      }
    }
    expect(gebucht).toBeGreaterThan(FAELLE / 3);
  });

  it("Direktbuchung auf eine Kategorie: die Umsatzsteuer trägt die KOST1, sonst wie ohne KOST", () => {
    const z = zufall(kr === "SKR03" ? 41 : 42);
    for (let i = 0; i < FAELLE; i++) {
      const steuersatz = z.wahl([1900, 700] as const);
      const amount = z.wahl([1, -1]) * betrag(z);
      const angabe = { kategorie: "erloese", steuersatz } as const;
      const fall = `Direkt ${kr} #${i} ${amount} ${steuersatz}`;
      const alt = kategoriePosting(angabe, amount, kr);
      const neu = kategoriePosting(angabe, amount, kr, { kost1: "A", kost2: "X" });
      pruefeGegenueberAlt(kr, neu, alt, fall);
      for (const l of nurSteuer(kr, neu)) expect(l.kost1, fall).toBe("A");
    }
  });
});
