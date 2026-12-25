import { andererMix, ohneSteueranteile, paidTaxShares, type InvoiceTotals, type TaxShare } from "@haben/core";
import { and, asc, eq, inArray } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceTotalsById } from "./invoice-taxes.ts";

/**
 * Stände des Steuermix einer Rechnung, Zeile für Zeile ihrer Verrechnungen in der Reihenfolge, in der sie entstanden sind:
 * vorn der aktuelle Rest, danach jeder frühere Stand. Eine Verrechnung nimmt das Entgelt der Gegenrechnung weg, also deren
 * Steueranteile; die Gegenzeile einer Aufhebung gibt es zurück (netto je Gegenrechnung). Die früheren Stände braucht
 * recordedTaxShares: Ein Anteil, der zum Rest vor einer Aufhebung gebucht wurde, gilt weiter (§ 17 Abs. 1 Satz 8 UStG).
 */
export function mixeNachVerrechnungen(
  totals: InvoiceTotals,
  zeilen: readonly { counterInvoiceId: string; amount: number }[],
  gegen: Map<string, InvoiceTotals>,
): InvoiceTotals[] {
  const staende = zeilen.map((_, i) => {
    const weg = [...verrechnetJeGegenrechnung(zeilen.slice(0, i + 1))].flatMap(([id, betrag]) => paidTaxShares(gegen.get(id) ?? totals, betrag));
    return weg.length > 0 ? ohneSteueranteile(totals, weg) : totals;
  });
  return staende.length > 0 ? [staende.at(-1)!, ...staende.slice(0, -1)] : [totals];
}

/**
 * Was je Gegenrechnung verrechnet bleibt: die Zeilen zusammengezählt, die Gegenzeile einer Aufhebung abgezogen, nur über 0.
 * Die eine Regel für den Mix nach Verrechnungen (mixeNachVerrechnungen) und den offenen Teil einer Korrektur (offene-posten.ts):
 * Beide müssen gleich runden, sonst verschiebt eine Ausbuchung einen Cent zwischen den Sätzen (#2136).
 */
export function verrechnetJeGegenrechnung(zeilen: readonly { counterInvoiceId: string; amount: number }[]): Map<string, number> {
  const netto = new Map<string, number>();
  for (const z of zeilen) netto.set(z.counterInvoiceId, (netto.get(z.counterInvoiceId) ?? 0) + z.amount);
  return new Map([...netto].filter(([, betrag]) => betrag > 0));
}

/** Verrechnungszeilen der Rechnungen in der Reihenfolge, in der sie entstanden sind (die Gegenzeile einer Aufhebung danach) */
export async function verrechnungsZeilen(
  ids: readonly string[],
  q: Db | Tx,
): Promise<{ invoiceId: string; counterInvoiceId: string; amount: number; date: string }[]> {
  if (ids.length === 0) return [];
  const s = schema.invoiceSettlements;
  return q
    .select({ invoiceId: s.invoiceId, counterInvoiceId: s.counterInvoiceId, amount: s.amount, date: s.date })
    .from(s)
    .where(inArray(s.invoiceId, [...ids]))
    .orderBy(asc(s.createdAt), asc(s.id));
}

/**
 * Mix einer Rechnung nach ihren Korrekturen (#1586): Eine Korrektur mindert das Entgelt der Rechnung je Satz um ihre eigenen
 * Steueranteile, wie eine Verrechnung die der Gegenrechnung wegnimmt (mixeNachVerrechnungen). Ein Skonto auf den Rest
 * mindert dann die Entgelte, die nach der Korrektur übrig sind (§ 17 Abs. 1 Satz 1 UStG), nicht den Mix der Rechnung.
 * Die Korrekturen tragen negative Beträge; null, wenn eine einen Satz hat, den die Rechnung nicht hat.
 */
export function mixNachKorrekturen(totals: InvoiceTotals, korrekturen: readonly InvoiceTotals[]): InvoiceTotals | null {
  const weg = korrekturen.flatMap((k) => k.taxes.map((t) => ({ rate: t.rate, base: -t.base, tax: -t.tax })));
  if (weg.some((w) => !totals.taxes.some((t) => t.rate === w.rate))) return null;
  return ohneSteueranteile(totals, weg);
}

/**
 * Steuermix je Rechnung nach Verrechnungen (mixeNachVerrechnungen): Nur der Rest ist vereinnahmbar, und nur darüber
 * verteilen sich die Zahlungen — sonst trüge bei zwei Steuersätzen der zurückgenommene Satz die Steuer mit (Befunde 2 und 3
 * im Review zu #877). Rechnungen ohne Verrechnung fehlen in der Map, für sie gilt ihr voller Mix.
 *
 * Ein Storno behält seinen Mix, dahinter stehen die Stände der stornierten Rechnung (stornosNachVerrechnung): Seine
 * Erstattung kann einen Satz tragen, den nur die Zahlung nach der Verrechnung hatte (#3862).
 *
 * Die eine Stelle dafür: Voranmeldung (vat-figures.ts), EÜR (reports.ts) und Bankabgleich (settled-amounts.ts) lesen dieselben
 * Stände, damit alle dieselbe Zahlung gleich aufteilen.
 */
export async function mixNachVerrechnungen(totals: Map<string, InvoiceTotals>, q: Db | Tx): Promise<Map<string, InvoiceTotals[]>> {
  const ids = [...totals.keys()];
  const rows = await verrechnungsZeilen(ids, q);
  const gegen = await invoiceTotalsById([...new Set(rows.map((r) => r.counterInvoiceId))], q);
  const out = new Map<string, InvoiceTotals[]>();
  for (const id of ids) {
    const eigene = rows.filter((r) => r.invoiceId === id);
    if (eigene.length > 0) out.set(id, mixeNachVerrechnungen(totals.get(id)!, eigene, gegen));
  }
  for (const [id, { mixe }] of await stornosNachVerrechnung(ids, q)) out.set(id, [totals.get(id)!, ...mixe]);
  return out;
}

/** Steuermix mit den Anteilen in umgekehrtem Vorzeichen, wie ihn ein Storno trägt */
export const gegenMix = (anteile: readonly TaxShare[]): InvoiceTotals => ohneSteueranteile({ net: 0, tax: 0, gross: 0, taxes: [] }, anteile);

/**
 * Stornos unter `ids`, deren Rechnung einmal verrechnet war und dadurch einen anderen Mix hatte: je Storno die stornierte
 * Rechnung und deren Stände mit dem Vorzeichen des Stornos. Aufgehoben ist die Verrechnung immer (assertNichtAusgebucht), die
 * Zahlungen davor tragen aber weiter die Sätze von damals.
 */
export async function stornosNachVerrechnung(ids: readonly string[], q: Db | Tx): Promise<Map<string, { rechnung: string; mixe: InvoiceTotals[] }>> {
  if (ids.length === 0) return new Map();
  const { invoices, invoiceSettlements } = schema;
  const stornos = await q
    .select({ id: invoices.id, rechnung: invoices.correctsId })
    .from(invoices)
    .where(
      and(
        inArray(invoices.id, [...ids]),
        eq(invoices.kind, "storno"),
        inArray(invoices.correctsId, q.select({ id: invoiceSettlements.invoiceId }).from(invoiceSettlements)),
      ),
    );
  if (stornos.length === 0) return new Map();
  const totals = await invoiceTotalsById([...new Set(stornos.map((s) => s.rechnung!))], q);
  const mixe = await mixNachVerrechnungen(totals, q);
  return new Map(
    stornos.flatMap(({ id, rechnung }) => {
      const staende = mixe.get(rechnung!) ?? [];
      return staende.some((mix) => andererMix(totals.get(rechnung!)!, mix))
        ? [[id, { rechnung: rechnung!, mixe: staende.map((mix) => gegenMix(mix.taxes)) }] as const]
        : [];
    }),
  );
}
