import { invoiceVerrechnungPosting, type Kontenrahmen } from "@haben/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { formatDate } from "../../../lib/format.ts";
import { today } from "../../today.ts";
import type { Posting } from "../buchhaltung/index.ts";
import { lockInvoices } from "./advance-vat.ts";
import { type Invoice, listInvoices } from "./invoices.ts";
import { offeneKorrekturen } from "./offene-korrekturen.ts";
import { bucheVerrechnung, verrechnungsBeschreibung } from "./verrechnung-buchen.ts";

/*
 * Korrektur aus dem Fremdsystem, die den Rest einer unbezahlten Rechnung aufhebt (#4612): In Haben selbst wäre das ein
 * Storno (#877, #2037). Die Datei aus dem Fremdsystem bleibt eine Korrektur; Haben verrechnet die Rechnung beim Übernehmen
 * mit ihren Korrekturen, so gilt sie als aufgehoben und nichts bleibt offen. Verrechnet wird zum Datum des jüngsten der
 * Belege: früher ging die Aufrechnung nicht (verrechnung.ts).
 * Die Umsatzsteuer hängt nicht an diesem Tag, sondern an der Korrektur (§ 17 Abs. 1 UStG,
 * https://www.gesetze-im-internet.de/ustg_1980/__17.html).
 */

export interface Aufhebung {
  /** Tag der Verrechnungen */
  date: string;
  /** Je Korrektur mit offenem Rest eine Verrechnung; `korrekturId` null ist die, die gerade übernommen wird */
  schritte: { korrekturId: string | null; number: string; amount: number }[];
}

type NeueKorrektur = { number: string; issueDate: string; net: number; gross: number };

const festgeschriebeneKorrekturen = (invoiceId: string, q: Db | Tx) =>
  q
    .select({ id: schema.invoices.id, number: schema.invoices.number, issueDate: schema.invoices.issueDate, net: schema.invoices.net })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.correctsId, invoiceId), eq(schema.invoices.kind, "korrektur"), eq(schema.invoices.status, "final")))
    .orderBy(asc(schema.invoices.issueDate), asc(schema.invoices.number));

/** Vor dem ersten Audit-Eintrag, wie die Rechnung selbst: Eine gleichzeitige Verrechnung hielte sonst eine Korrektur */
export async function sperreKorrekturen(tx: Tx, invoiceId: string): Promise<void> {
  const korrekturen = await festgeschriebeneKorrekturen(invoiceId, tx);
  await lockInvoices(
    tx,
    korrekturen.map((k) => k.id),
  );
}

/** Was von der Rechnung durch Verrechnungen ausgeglichen ist; anderes Bezahltes ist Geld oder ausgebucht */
async function verrechnet(invoiceId: string, q: Db | Tx): Promise<number> {
  const [row] = await q
    .select({ summe: sql`coalesce(sum(${schema.invoiceSettlements.amount}), 0)`.mapWith(Number) })
    .from(schema.invoiceSettlements)
    .where(eq(schema.invoiceSettlements.invoiceId, invoiceId));
  return row?.summe ?? 0;
}

/**
 * Der späteste Tag, an dem sich am Ausgleich der Rechnung oder einer ihrer Korrekturen etwas geändert hat, Gegenzeilen
 * eingeschlossen: Eine davor datierte Verrechnung glich an den Tagen dazwischen doppelt aus
 */
async function letzteBewegung(ids: string[], q: Db | Tx): Promise<string | null> {
  const { allocations, bankTransactions, cashEntries, invoiceSettlements, invoices, writeOffs } = schema;
  const belege = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const [row] = await q
    .select({
      tag: sql<string | null>`greatest(
        (select max(s.date) from ${invoiceSettlements} s where s.invoice_id in (${belege})),
        (select max(coalesce(a.date, b.booking_date)) from ${allocations} a
          left join ${bankTransactions} b on b.id = a.transaction_id where a.invoice_id in (${belege})),
        (select max(w.date) from ${writeOffs} w where w.invoice_id in (${belege})),
        (select max(c.date) from ${cashEntries} c where c.invoice_id in (${belege})))::text`,
    })
    .from(invoices)
    .where(eq(invoices.id, ids[0]!));
  return row?.tag ?? null;
}

/**
 * Wie `neu` die Rechnung aufhebt, oder null: Dazu braucht es eine frühere Korrektur (eine Datei allein wäre ein Storno),
 * auf die Rechnung ist nichts gezahlt oder ausgebucht, und Netto wie offener Betrag gehen genau auf.
 */
export async function aufhebungDurch(original: Invoice, neu: NeueKorrektur, q: Db | Tx): Promise<Aufhebung | null> {
  if (original.variant === "schluss" || original.paymentMethod === "bereits_bezahlt") return null;
  const korrekturen = await festgeschriebeneKorrekturen(original.id, q);
  if (korrekturen.length === 0 || korrekturen.reduce((rest, k) => rest + k.net, original.net + neu.net) !== 0) return null;
  const [liste] = await listInvoices(today(), original.id, q);
  if (!liste || liste.paid !== (await verrechnet(original.id, q))) return null;
  const guthaben = new Map((await offeneKorrekturen(original.id, q)).map((k) => [k.id, -k.open]));
  const offene = [
    ...korrekturen.map((k) => ({ korrekturId: k.id as string | null, number: k.number!, guthaben: guthaben.get(k.id) ?? 0 })),
    { korrekturId: null, number: neu.number, guthaben: -neu.gross },
  ];
  const { rest, schritte } = offene.reduce(
    (stand, k) => {
      const amount = Math.min(stand.rest, k.guthaben);
      if (amount <= 0) return stand;
      return { rest: stand.rest - amount, schritte: [...stand.schritte, { korrekturId: k.korrekturId, number: k.number, amount }] };
    },
    { rest: liste.open, schritte: [] as Aufhebung["schritte"] },
  );
  if (rest !== 0) return null;
  const bewegt = await letzteBewegung([original.id, ...korrekturen.map((k) => k.id)], q);
  const tage = [original.issueDate, neu.issueDate, ...korrekturen.map((k) => k.issueDate), ...(bewegt ? [bewegt] : [])];
  const date = tage.sort().at(-1)!;
  return { date, schritte };
}

/** Verrechnet wird nie mit einem Datum in der Zukunft (verrechnung.ts) */
export function aufhebungProblem(aufhebung: Aufhebung | null): string | null {
  if (!aufhebung || aufhebung.date <= today()) return null;
  return `Diese Korrektur hebt die Rechnung auf, und Haben verrechnet sie zum ${formatDate(aufhebung.date)}. Übernimm sie erst ab diesem Tag`;
}

/** Verrechnet die Rechnung mit ihren Korrekturen; `korrekturId` ist die eben übernommene */
export async function hebeAuf(tx: Tx, actor: string, original: Invoice, korrekturId: string, aufhebung: Aufhebung): Promise<void> {
  for (const schritt of aufhebung.schritte) {
    await bucheVerrechnung(
      tx,
      actor,
      original,
      { id: schritt.korrekturId ?? korrekturId, number: schritt.number },
      { amount: schritt.amount, date: aufhebung.date, note: `Rechnung durch Korrekturen aufgehoben` },
    );
  }
}

/** Die Buchungen dazu für „So wird gebucht“ */
export function aufhebungsBuchungen(original: Invoice, aufhebung: Aufhebung, kontenrahmen: Kontenrahmen): Posting[] {
  return aufhebung.schritte.flatMap((schritt) =>
    [schritt.amount, -schritt.amount].map((betrag) => ({
      date: aufhebung.date,
      description: verrechnungsBeschreibung(original, schritt),
      sourceType: "verrechnung" as const,
      sourceId: original.id,
      lines: invoiceVerrechnungPosting(betrag, kontenrahmen),
    })),
  );
}
