import { andererMix, erfasstVorAusbuchung, mitAllenSaetzen, settlementTaxShares, type Cents, type InvoiceTotals, type TaxShare } from "@haben/core";
import { sql } from "drizzle-orm";
import type { Tx } from "../../db/index.ts";
import { invoiceTotalsById, rechnungKost1 } from "../rechnungen/index.ts";
import { korrekturStaende, restNachKorrekturen } from "./rest-nach-korrekturen.ts";
import { erfasstAuf, invoiceTaxSharesWithKost1, invoiceTaxSharesWithRecorded } from "./settled-amounts.ts";

const summe = (betraege: readonly Cents[]) => betraege.reduce((sum, betrag) => sum + betrag, 0);

/**
 * Steueranteile von Skonto oder Forderungsausfall auf eine Rechnung, verteilt über den Rest nach ihren Korrekturen
 * (restNachKorrekturen), dazu die bis dahin erfassten (`recorded`) und ob eine erstattete Korrektur den Rest gemindert hat. Null,
 * wenn sich der Rest nicht je Satz bestimmen lässt. Erst nach dem Sperren der Rechnung aufrufen.
 *
 * `gleichtAus`: Bei Ist meldet nur eine Zahlung den Unterschied früherer Zahlungen zum Rest nach einer Korrektur (#3906). Ein Teil
 * lässt ihn für die nächste übrig, erst die Ausbuchung des ganzen Rests räumt „Umsatzsteuer nicht fällig“. Bei Soll meldet ihn
 * niemand nach. Ohne `gleichtAus` trägt die Ausbuchung nur ihren eigenen Anteil (erfasstVorAusbuchung), auch dann, wenn eine
 * Verrechnung wieder aufgehoben ist.
 */
export async function ausbuchungsAnteile(
  tx: Tx,
  invoiceId: string,
  totals: InvoiceTotals,
  amount: Cents,
  gleichtAus: boolean,
): Promise<{ shares: TaxShare[]; recorded: TaxShare[]; nachErstattung: boolean } | null> {
  const { settled, bisher, mixe, nachVerrechnungen } = await erfasstAuf(tx, invoiceId, totals);
  const staende = await korrekturStaende(sql`select ${invoiceId}::uuid, ${invoiceId}::uuid, 'infinity'::timestamptz`, tx);
  const korrekturen = staende.get(invoiceId) ?? [];
  const korrekturTotals = await invoiceTotalsById(
    korrekturen.map((k) => k.id),
    tx,
  );
  const ausgebucht = amount + summe(bisher.filter((b) => !b.zahlung).map((b) => b.amount));
  const rest = restNachKorrekturen(totals, korrekturen, korrekturTotals, { ausgebucht, nachVerrechnungen });
  if (!rest) return null;
  const { entgelt, zuErledigen } = rest;
  const recorded = bisher.flatMap((b) => b.shares);
  const geaendert = [entgelt, zuErledigen, ...mixe].some((mix) => andererMix(totals, mix));
  const anteile = (alles: boolean) =>
    alles || !geaendert
      ? settlementTaxShares(zuErledigen, settled, recorded, amount)
      : settlementTaxShares(entgelt, settled, erfasstVorAusbuchung(entgelt, bisher), amount);
  const berechnet = anteile(gleichtAus);
  // Stellte eine Korrektur die ganze Rechnung auf einen neuen Satz um, trägt eine Zahlung von vor #3862 gar keinen Anteil. Der
  // Unterschied ist dann ihr ganzer Betrag; den kann nur eine Zahlung nachholen, die Ausbuchung ginge nicht auf.
  const shares = summe(berechnet.flatMap((s) => [s.base, s.tax])) === amount ? berechnet : anteile(false);
  const nachErstattung = entgelt !== zuErledigen;
  return {
    shares: nachErstattung || korrekturen.some((k) => k.offen < 0) ? mitAllenSaetzen(totals, shares) : shares,
    recorded,
    nachErstattung,
  };
}

/**
 * Anteile des Rests, den ein Schritt zusammen mit einer Zahlung als Skonto oder Forderungsausfall ausbucht, wenn eine erstattete
 * Korrektur ihn gemindert hat; vor der Zahlung zu rechnen. Zahlung (zahlungMitAusbuchung) und Ausbuchung (`vorgabe` in
 * bookWriteOff) nehmen dann beide diese Anteile, so gehen sie je Satz zusammen auf. Sonst undefined: Die Zahlung verteilt sich für
 * sich, die Ausbuchung danach trägt den Rest.
 */
export async function ausfallNachErstattung(tx: Tx, invoiceId: string, rest: Cents): Promise<TaxShare[] | undefined> {
  if (rest <= 0) return undefined;
  const totals = (await invoiceTotalsById([invoiceId], tx)).get(invoiceId)!;
  const anteile = await ausbuchungsAnteile(tx, invoiceId, totals, rest, false);
  return anteile?.nachErstattung ? anteile.shares : undefined;
}

/**
 * Anteile und KOST1-Teile einer Zahlung, mit `ausfall` (ausfallNachErstattung) nur, was nach ihm von der Rechnung übrig ist. Für
 * sich verteilt ginge sie über die volle Rechnung: Bei Ist meldete sie auch vom ausgefallenen Teil den Satz, den die Korrektur
 * zurücknahm, und die Ausbuchung könnte das nicht mehr berichtigen (#4136).
 */
export async function zahlungMitAusbuchung(tx: Tx, invoiceId: string, totals: InvoiceTotals, amount: Cents, ausfall?: readonly TaxShare[]) {
  if (!ausfall) return invoiceTaxSharesWithKost1(tx, invoiceId, totals, amount);
  const ausgebucht = summe(ausfall.flatMap((a) => [a.base, a.tax]));
  const { shares: zusammen, recorded } = await invoiceTaxSharesWithRecorded(tx, invoiceId, totals, amount + ausgebucht);
  const shares = zusammen.map((s) => {
    const weg = ausfall.filter((a) => a.rate === s.rate);
    return { rate: s.rate, base: s.base - summe(weg.map((a) => a.base)), tax: s.tax - summe(weg.map((a) => a.tax)) };
  });
  return { shares, kost1: await rechnungKost1(tx, invoiceId, recorded, shares) };
}
