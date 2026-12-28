import type { InvoiceTotals } from "./invoice.ts";
import type { BasisPoints, Cents } from "./money.ts";
import { verteileErloesabzug } from "./invoice-revenue.ts";
import { abziehbareSteuer, buchungsAnteil } from "./vorsteuerabzug.ts";
import { ACCOUNTS, inputTaxCode, paidTaxShares, side, inputTaxAccount, type Kontenrahmen, type PostingLine, type TaxShare } from "./posting.ts";
import { nachKost1, steuerzeilen, type Kost1Betrag } from "./steuer-kost1.ts";

/**
 * Erhaltenes Skonto auf einen Beleg, amount mit dem Vorzeichen einer Zahlung (Ausgang negativ):
 * Verbindlichkeiten an erhaltene Skonti und Vorsteuer, anteilig je Steuersatz. Ohne Vorsteuerabzug
 * (Kleinunternehmer) mindert das Skonto den Aufwand in voller Höhe.
 *
 * `zwischenkontoAnteile` (#786): Der Beleg ist eine Gutschrift, deren Vorsteuerminderung noch auf dem Zwischenkonto
 * steht. Der ausgebuchte Rest erstattet nichts mehr, seine Steuer wird also nicht gezogen, sondern vom Zwischenkonto
 * abgeschrieben — mit Steuerschlüssel und Bemessungsgrundlage, in der Richtung der bisherigen Steuerzeile. Die Anteile
 * kommen fertig herein statt aus `paidTaxShares` dieses Betrags: Sonst rechnete die Ausbuchung für sich, und zusammen mit
 * den vorherigen Teilerstattungen läge die Steuer einen Cent neben der des Belegs (etwa 5,80 € von 9,28 € erstattet und
 * 3,48 € als Skonto ausgebucht: 93 + 56 statt 93 + 55).
 */
export function documentWriteOffPosting(
  totals: InvoiceTotals,
  amount: Cents,
  kontenrahmen: Kontenrahmen,
  vorsteuerAbzug: boolean | BasisPoints,
  /** Anteile je Steuersatz, die vom Zwischenkonto abgeschrieben werden; null = Vorsteuer wie bisher */
  zwischenkontoAnteile: readonly TaxShare[] | null = null,
  /** Kumuliert gerundete abziehbare Steuer bei weiteren Skonto-Ausbuchungen. */
  abzugsAnteile: readonly TaxShare[] | null = null,
  /** Stand der Vorsteuer des Belegs je Satz und KOST1 (#484): Die Minderung der Vorsteuer wird danach geteilt */
  kost1Gewichte?: ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>,
): PostingLine[] {
  const accounts = ACCOUNTS[kontenrahmen];
  const lines: PostingLine[] = [side(accounts.verbindlichkeiten, -amount, true, null)];
  for (const [index, { rate, base: originalBase, tax: originalTax }] of paidTaxShares(totals, -amount).entries()) {
    const base = zwischenkontoAnteile?.find((s) => s.rate === rate)?.base ?? originalBase;
    const tax = originalBase + originalTax - base;
    const anteil = buchungsAnteil(vorsteuerAbzug, totals.taxes.find((t) => t.rate === rate)?.vorsteuerAnteil);
    const deductible = (zwischenkontoAnteile ?? abzugsAnteile)?.find((s) => s.rate === rate)?.tax ?? abziehbareSteuer(tax, anteil);
    if (anteil === 0 || rate === 0) {
      if (base + tax !== 0) lines.push(side(accounts.skontiErhalten, base + tax, false, anteil > 0 ? inputTaxCode(rate) : "keineVSt"));
      continue;
    }
    const code = inputTaxCode(rate);
    if (base !== 0) lines.push(side(accounts.skontiErhalten, base, false, code));
    if (tax - deductible !== 0) lines.push(side(accounts.skontiErhalten, tax - deductible, false, "keineVSt"));
    if (deductible !== 0) {
      // Je KOST1 eine Zeile, wenn der Beleg die Vorsteuer mit KOST1 gebucht hat (#484)
      const gewichte = kost1Gewichte?.get(rate);
      const teile = gewichte?.some((g) => g.kost1) ? nachKost1(deductible, gewichte) : [{ kost1: null, betrag: deductible }];
      const konto = zwischenkontoAnteile ? accounts.vorsteuerNochNichtAbziehbar : inputTaxAccount(kontenrahmen, rate);
      // Auf dem Zwischenkonto mit der Bemessungsgrundlage, wie die Umbuchung beim Ausgleich (#786); sie steht an der Zeile ohne KOST1
      // bzw. an der ersten, damit ihre Summe die des Anteils bleibt
      const basis = zwischenkontoAnteile ? (zwischenkontoAnteile.find((s) => s.rate === rate)?.base ?? base) : null;
      const zeilen = steuerzeilen(teile, index, (betrag) => side(konto, betrag, false, code));
      lines.push(...zeilen.map((zeile, i) => (basis !== null && i === 0 ? { ...zeile, basis } : zeile)));
    }
  }
  return lines.filter((line) => line.debit !== 0 || line.credit !== 0);
}

/** Eine gebuchte Aufwandszeile eines Belegs; `betrag` ist Soll minus Haben */
export interface Aufwandszeile extends Pick<PostingLine, "account" | "kost1" | "kost2"> {
  betrag: Cents;
}

/**
 * Nachlass eines Dritten auf einen Beleg (#1895), etwa ein Gutschein des Marktplatzes; amount mit dem Vorzeichen einer Zahlung
 * (Ausgang negativ). Verbindlichkeiten an den Aufwand des Belegs, anteilig nach dessen Zeilen und mit ihren Kostenstellen: Der
 * Nachlass mindert die Anschaffungskosten (§ 255 Abs. 1 Satz 3 HGB). Die Vorsteuer bleibt (UStAE 17.2 Abs. 7), darum ohne
 * Steuerschlüssel.
 */
export function nachlassDritterPosting(amount: Cents, aufwand: readonly Aufwandszeile[], kontenrahmen: Kontenrahmen): PostingLine[] {
  if (aufwand.reduce((summe, zeile) => summe + zeile.betrag, 0) === 0) throw new RangeError("Der Beleg hat keinen Aufwand, den der Nachlass mindert");
  const anteile = verteileErloesabzug(
    -amount,
    aufwand.map((zeile) => zeile.betrag),
  );
  const lines = aufwand.map(({ account, kost1, kost2 }, i) => ({
    ...side(account, anteile[i]!, false, null),
    ...(kost1 ? { kost1 } : {}),
    ...(kost2 ? { kost2 } : {}),
  }));
  return [side(ACCOUNTS[kontenrahmen].verbindlichkeiten, -amount, true, null), ...lines].filter((line) => line.debit !== 0 || line.credit !== 0);
}
