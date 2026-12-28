import {
  ACCOUNTS,
  elternkonto,
  invoiceRevenueShares,
  istAnlagenabgangKonto,
  istRechnungsErloesKonto,
  type Erloeswaehrung,
  type InvoiceRevenuePosition,
  type InvoiceTotals,
  type Kontenrahmen,
} from "@haben/core";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/index.ts";

/*
 * Früher verteilte Haben den Gesamtrabatt allein nach der Summe der Positionen eines Satzes. Heben die sich auf, trugen die
 * Kostenstellen den Erlös vor Rabatt. Was so gebucht ist, bleibt; ein Storno nimmt genau diese Beträge zurück. Wie ein
 * Beleg gebucht ist, steht nur im Journal.
 */

/** Dieselben Positionen, verteilt wie früher */
export const fruehereVerteilung = (positionen: readonly InvoiceRevenuePosition[]): InvoiceRevenuePosition[] =>
  positionen.map(({ discount: _, ...position }) => position);

/** `satz` hält die Steuersätze auseinander: In Satz und Kostenstelle zählen das eingebaute und die eigenen Erlöskonten zusammen */
type Erloeszeile = { kost1?: string | null; kost2?: string | null; satz: string; betrag: number };

/** Eigene Erlöskonten (#1281) gibt es erst seit der heutigen Verteilung, sie unterscheiden also keine frühere von ihr */
function kennung(zeilen: Erloeszeile[]): string {
  const summen = new Map<string, Erloeszeile>();
  for (const zeile of zeilen) {
    const key = JSON.stringify([zeile.satz, zeile.kost1 ?? null, zeile.kost2 ?? null]);
    summen.set(key, { ...zeile, betrag: zeile.betrag + (summen.get(key)?.betrag ?? 0) });
  }
  return [...summen.values()]
    .filter(({ betrag }) => betrag !== 0)
    .map(({ kost1, kost2, betrag }) => JSON.stringify([kost1 ?? null, kost2 ?? null, betrag]))
    .sort()
    .join();
}

/** Vergleichbar mit `gebuchteErloese`; für ein Storno mit umgekehrtem Vorzeichen */
export const erloesKennung = (positionen: readonly InvoiceRevenuePosition[], vorzeichen: 1 | -1 = 1) =>
  kennung(positionen.map(({ taxRate, kost1, kost2, net }) => ({ satz: String(taxRate), kost1, kost2, betrag: vorzeichen * net })));

/** Jedes Konto, auf das invoicePosting einen Erlös bucht; nicht steuerbare stehen auf dem für Schadenersatz */
const istErloeskonto = (kontenrahmen: Kontenrahmen, konto: string) =>
  istRechnungsErloesKonto(kontenrahmen, konto) || istAnlagenabgangKonto(kontenrahmen, konto) || konto === ACCOUNTS[kontenrahmen].schadenersatz;

/** Die Erlöszeilen jeder einzelnen Buchung zu diesem Beleg, in der Reihenfolge des Buchens */
export async function gebuchteErloese(q: Db | Tx, belegId: string): Promise<string[]> {
  const rows = await q.execute<{
    id: string;
    kontenrahmen: Kontenrahmen;
    account: string;
    parent: string | null;
    tax_code: string | null;
    kost1: string | null;
    kost2: string | null;
    betrag: number;
  }>(sql`
    select e.id, e.kontenrahmen, l.account, o.parent_category as parent, l.tax_code, l.kost1, l.kost2, (l.credit - l.debit)::bigint as betrag
      from journal_entries e join journal_lines l on l.entry_id = e.id
      left join own_accounts o on o.kontenrahmen = e.kontenrahmen and o.account = l.account
     where e.source_type = 'invoice' and e.source_id = ${belegId} and l.credit <> l.debit
     order by e.created_at, e.id`);
  const erloese = [...rows].flatMap((r) => {
    const account = elternkonto(r.kontenrahmen, r.account, r.parent);
    return istErloeskonto(r.kontenrahmen, account) ? [{ ...r, satz: `${account} ${r.tax_code}`, betrag: Number(r.betrag) }] : [];
  });
  const buchungen = [...new Set(erloese.map((r) => r.id))];
  return buchungen.map((id) => kennung(erloese.filter((r) => r.id === id)));
}

/** Netto je Satz und Kostenstelle in Euro, wie die Buchung des Belegs es trägt */
export function erloesPositionen(
  positionen: readonly InvoiceRevenuePosition[],
  taxes: InvoiceTotals["taxes"],
  waehrung?: Erloeswaehrung,
): InvoiceRevenuePosition[] {
  const erloese = invoiceRevenueShares(positionen, taxes, waehrung);
  return [...erloese].flatMap(([taxRate, teile]) => teile.map(({ betrag, ...kostenstellen }) => ({ taxRate, net: betrag, ...kostenstellen })));
}

/** Die Positionen eines Stornos, `frueher` nur, wenn der stornierte Beleg so gebucht ist */
export async function stornoWieGebucht(
  q: Db | Tx,
  storniertId: string,
  { heute, frueher }: { heute: InvoiceRevenuePosition[]; frueher: InvoiceRevenuePosition[] },
  taxes: InvoiceTotals["taxes"],
  waehrung?: Erloeswaehrung,
): Promise<InvoiceRevenuePosition[]> {
  const [neu, alt] = [heute, frueher].map((positionen) => erloesKennung(erloesPositionen(positionen, taxes, waehrung), -1));
  return neu !== alt && (await gebuchteErloese(q, storniertId)).includes(alt!) ? frueher : heute;
}
