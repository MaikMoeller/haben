import { sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { melden, WEBHOOK_ACTOR } from "../webhooks/index.ts";
import { invoicePaymentGroup, invoicePaymentGroups } from "./advance-payment-group.ts";

/** Art einer Zahlungszeile in der REST-API */
export type ZahlungsArt = "bank" | "kasse" | "verrechnung" | "ausbuchung";

export interface Zahlungszeile {
  id: string;
  /** Tag, an dem die Zahlung wirkt: bei der Bank der Tag der Zuordnung, sonst der Buchungstag des Umsatzes */
  date: string;
  /** Mit dem Vorzeichen des bezahlten Betrags. Gegenzeilen kehren das Vorzeichen um, Rücklastschriften sind negativ. */
  amount: number;
  kind: ZahlungsArt;
  /** Gegenzeile: die aufgehobene Zeile */
  reverses: string | null;
}

// Einmal je Zuordnung, auch wenn Original und Ersatz dieselbe Zahlung anzeigen (#104).
const ZAHLUNGSZEILEN = sql`(
  select a.invoice_id, a.id, coalesce(a.date, b.booking_date) as date, a.amount, 'bank' as kind, a.reverses_id as reverses, a.created_at
    from allocations a join bank_transactions b on b.id = a.transaction_id
  union all select invoice_id, id, date, amount, 'kasse', reverses_id, created_at from cash_entries
  union all select invoice_id, id, date, amount, 'verrechnung', reverses_id, created_at from invoice_settlements
  union all select invoice_id, id, date, amount, 'ausbuchung', reverses_id, created_at from write_offs
)`;
const REIHENFOLGE = sql`z.date, z.created_at, z.id`;
const FELDER = sql`z.id, to_char(z.date, 'YYYY-MM-DD') as date, z.amount, z.kind, z.reverses`;

type Zeile = Omit<Zahlungszeile, "amount"> & { amount: string };

/**
 * Zahlungen auf die Rechnung (#3551) aus Bank, Kasse, Verrechnung und Ausbuchung, mit Gegenzeilen, nach Datum. Beim
 * Rechnungsaustausch auch die Zahlungen auf die ersetzten Rechnungen, bei einer Schlussrechnung in der Bilanz auf die ganze
 * Kette, wie die Zahlungen in der Oberfläche
 * (invoicePaymentGroup); Zahlungen auf einen Abschlag nicht.
 */
export async function rechnungZahlungen(invoiceId: string): Promise<Zahlungszeile[]> {
  const ids = await invoicePaymentGroup(invoiceId);
  const rows = await db.execute<Zeile>(sql`select ${FELDER} from ${ZAHLUNGSZEILEN} z where z.invoice_id in ${ids} order by ${REIHENFOLGE}`);
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

/** Zahlungen je Kontakt an der ursprünglich bebuchten Rechnung, ohne Mehrfachzählung beim Rechnungsaustausch. */
export async function kontaktZahlungen(contactId: string, limit: number, offset: number) {
  // Der LEFT JOIN liefert die Gesamtzahl im selben Stand auch dann, wenn die Seite hinter dem letzten Treffer liegt.
  type Treffer = (Zeile & { invoiceId: string }) | { id: null };
  const rows = await db.execute<Treffer & { total: number }>(sql`
    with zahlungen as (
      select z.* from ${ZAHLUNGSZEILEN} z join invoices i on i.id = z.invoice_id where i.contact_id = ${contactId}
    )
    select t.total, z.invoice_id as "invoiceId", ${FELDER}
    from (select count(*)::int as total from zahlungen) t
    left join (select * from zahlungen z order by ${REIHENFOLGE} limit ${limit} offset ${offset}) z on true
    order by ${REIHENFOLGE}`);
  const data = rows.flatMap(({ total, ...r }) => (r.id === null ? [] : [{ ...r, amount: Number(r.amount) }]));
  return { data, total: rows[0]!.total };
}

/**
 * Abgleich für rechnung.zahlung (#3551), wie bezahltMelden im Takt des Zustellers: Die Zahlungstabellen nehmen nur an,
 * also zeigt eine geänderte Zahl der Zeilen je festgeschriebener Rechnung eine neue Zahlung oder Aufhebung. Mehrere
 * Änderungen in einem Takt ergeben eine Meldung. webhook_rechnung_zahlung merkt sich den Stand auch ohne Abonnenten, damit
 * ein später angelegter Webhook keine alten Zahlungen bekommt. Gibt die Zahl der Rechnungen mit Zustellung zurück.
 */
export async function zahlungMelden(): Promise<number> {
  const zeilen = await db.execute<{ invoice_id: string; zeilen: number }>(sql`
    select invoice_id, count(*)::int as zeilen from (
      select invoice_id from allocations where invoice_id is not null
      union all select invoice_id from cash_entries where invoice_id is not null
      union all select invoice_id from invoice_settlements
      union all select invoice_id from write_offs where invoice_id is not null
    ) t group by invoice_id`);
  const je = new Map(zeilen.map((z) => [z.invoice_id, z.zeilen]));
  const kandidaten = await db.execute<{ id: string; gemeldet: number | null }>(sql`
    select i.id, w.zeilen as gemeldet from invoices i left join webhook_rechnung_zahlung w on w.invoice_id = i.id
    where i.status = 'final'`);
  // Jede Rechnung zählt die Zeilen ihrer Zahlungsgruppe (Rechnungsaustausch), wie rechnungZahlungen
  const gruppen = await invoicePaymentGroups(kandidaten.map((k) => k.id));
  const geaendert = kandidaten
    .map((k) => ({ invoice_id: k.id, gemeldet: k.gemeldet, zeilen: (gruppen.get(k.id) ?? [k.id]).reduce((n, id) => n + (je.get(id) ?? 0), 0) }))
    .filter((k) => k.zeilen > 0 && k.zeilen !== k.gemeldet);
  if (geaendert.length === 0) return 0;
  return withActor(WEBHOOK_ACTOR, async (tx) => {
    // Gleichzeitige Abgleiche mehrerer App-Container: Nur wer den Stand ändert, bekommt die Zeile zurück und meldet
    const t = schema.webhookRechnungZahlung;
    const neu = await tx
      .insert(t)
      .values(geaendert.map((g) => ({ invoiceId: g.invoice_id, zeilen: g.zeilen })))
      .onConflictDoUpdate({
        target: t.invoiceId,
        set: { zeilen: sql`excluded.zeilen`, gemeldetAt: sql`now()` },
        setWhere: sql`${t.zeilen} is distinct from excluded.zeilen`,
      })
      .returning({ invoiceId: t.invoiceId });
    // Nacheinander: alle Meldungen laufen in derselben Transaktion
    const zustellungen: number[] = [];
    for (const { invoiceId } of neu) zustellungen.push(await melden(tx, "rechnung.zahlung", invoiceId));
    return zustellungen.filter((n) => n > 0).length;
  });
}
