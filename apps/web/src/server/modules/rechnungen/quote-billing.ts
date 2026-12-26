import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { overlappingConfirmations } from "./confirmation-selection.ts";
import { billsConfirmation, confirmationsOfInvoice } from "./delivery-note-billed.ts";
import { InvoiceError } from "./invoice-error.ts";

/* Bezug einer Rechnung zum Angebot: Sperren der Angebote und welche Rechnung ein Angebot abrechnet (quotes.invoice_id) */

/** Bezug nur zu einem festgeschriebenen Angebot; ein Entwurf ließe sich sonst nicht mehr löschen */
export async function checkQuote(tx: Tx, quoteId: string | null | undefined) {
  if (!quoteId) return;
  const [quote] = await tx.select({ status: schema.quotes.status }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (quote?.status !== "final") throw new InvoiceError("Das Angebot ist nicht festgeschrieben.");
}

/**
 * Angebote, deren Abrechnungsstand eine Rechnung berühren kann: ihr Bezug (quote_id) und Angebote, die über
 * quotes.invoice_id auf sie zeigen (auch ältere Rechnungen ohne quote_id), das Angebot ihrer Auftragsbestätigung (#2828),
 * dazu `extra` (neuer Bezug beim Speichern)
 */
export async function quotesTouching(tx: Tx, invoiceIds: (string | null | undefined)[], extra: (string | null | undefined)[] = []): Promise<string[]> {
  const ids = invoiceIds.filter((i): i is string => Boolean(i));
  const linked =
    ids.length === 0
      ? []
      : [
          ...(await tx.select({ id: schema.invoices.quoteId }).from(schema.invoices).where(inArray(schema.invoices.id, ids))).map((r) => r.id),
          ...(await tx.select({ id: schema.quotes.id }).from(schema.quotes).where(inArray(schema.quotes.invoiceId, ids))).map((r) => r.id),
          ...(
            await tx
              .select({ id: schema.orderConfirmations.quoteId })
              .from(schema.invoices)
              .innerJoin(schema.orderConfirmations, billsConfirmation(sql`order_confirmations.id`))
              .where(inArray(schema.invoices.id, ids))
          ).map((r) => r.id),
        ];
  return [...new Set([...linked, ...extra].filter((q): q is string => Boolean(q)))].sort();
}

/**
 * Sperrt die Angebote nach id. Feste Reihenfolge überall, wo sich der Abrechnungsstand eines Angebots ändern kann:
 * Angebot, dann Rechnung, dann Nummernkreis, dann (mit dem ersten Audit-Eintrag) die Hash-Kette. quoteToInvoice sperrt das
 * Angebot ebenfalls zuerst. Zwei gleichzeitige Rechnungen zu einem Angebot warten so aufeinander, und die Prüfungen beim
 * Festschreiben sehen die jeweils andere.
 */
export async function lockQuotes(tx: Tx, quoteIds: string[]): Promise<string[]> {
  if (quoteIds.length > 0) {
    await tx.select({ id: schema.quotes.id }).from(schema.quotes).where(inArray(schema.quotes.id, quoteIds)).orderBy(asc(schema.quotes.id)).for("update");
  }
  return quoteIds;
}

/** Nach dem Sperren der Rechnung: Hat sich ihr Bezug seit dem Lesen geändert, wären die falschen Angebote gesperrt */
export async function assertQuotesLocked(tx: Tx, locked: string[], invoiceIds: (string | null | undefined)[], extra: (string | null | undefined)[] = []) {
  if ((await quotesTouching(tx, invoiceIds, extra)).some((q) => !locked.includes(q))) {
    throw new InvoiceError("Die Rechnung wurde gerade an anderer Stelle geändert. Bitte die Seite neu laden.");
  }
}

/** Rechnung über das ganze Angebot: normale Rechnung oder Schlussrechnung, nicht der Abschlag */
export const billsWholeQuote = or(isNull(schema.invoices.variant), eq(schema.invoices.variant, "schluss"));

/**
 * quotes.invoice_id (Angebot abgerechnet) aus den Rechnungen mit Bezug zum Angebot: die nicht stornierte Rechnung über das
 * ganze Angebot, festgeschriebene vor Entwürfen; nach einem Storno ist das Angebot wieder offen. Aufgerufen, wann immer sich Bezug, Rechnungsart oder
 * Status einer solchen Rechnung ändern kann. Ältere festgeschriebene Rechnungen ohne quote_id, die nur über
 * quotes.invoice_id verknüpft sind, bleiben stehen.
 */
export async function syncQuoteBilling(tx: Tx, quoteIds: (string | null | undefined)[]) {
  for (const quoteId of new Set(quoteIds.filter((q): q is string => Boolean(q)))) {
    // Gesperrt ist das Angebot schon (lockQuotes bzw. lockQuote am Anfang der Transaktion)
    const [quote] = await tx.select({ invoiceId: schema.quotes.invoiceId }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
    if (!quote) continue;
    if (quote.invoiceId) {
      const [current] = await tx
        .select({
          quoteId: schema.invoices.quoteId,
          lockedAt: schema.invoices.lockedAt,
          cancelled: sql<boolean>`${schema.invoices.id} in (${cancelledIds})`,
        })
        .from(schema.invoices)
        .where(eq(schema.invoices.id, quote.invoiceId));
      // Ältere Rechnung ohne quote_id rechnet das Angebot ab, solange sie nicht storniert ist
      if (current && current.quoteId === null && current.lockedAt && !current.cancelled) continue;
    }
    const [billing] = await tx
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(
        and(eq(schema.invoices.quoteId, quoteId), eq(schema.invoices.kind, "rechnung"), billsWholeQuote, sql`${schema.invoices.id} not in (${cancelledIds})`),
      )
      .orderBy(sql`${schema.invoices.status} <> 'final'`, desc(schema.invoices.createdAt))
      .limit(1);
    const invoiceId = billing?.id ?? null;
    if (invoiceId !== quote.invoiceId) {
      await tx.update(schema.quotes).set({ invoiceId, updatedAt: new Date() }).where(eq(schema.quotes.id, quoteId));
    }
  }
}

/**
 * Rechnungen zu den Bestätigungen eines Angebots, ohne festgeschrieben stornierte; „Rechnung aus Angebot“ rechnete sonst doppelt,
 * ebenso eine Rechnung zu einer anderen Bestätigung desselben Angebots, die sich mit `exceptConfirmationId` überschneidet
 */
export async function confirmationInvoiceOfQuote(quoteId: string, q: Db | Tx = db, exceptConfirmationId?: string): Promise<string | null> {
  const inv = schema.invoices;
  const rows = await q
    .select({ id: schema.orderConfirmations.id, number: inv.number, confirmation: schema.orderConfirmations.number })
    .from(inv)
    .innerJoin(schema.orderConfirmations, billsConfirmation(sql`order_confirmations.id`))
    .where(
      and(
        eq(schema.orderConfirmations.quoteId, quoteId),
        exceptConfirmationId ? ne(schema.orderConfirmations.id, exceptConfirmationId) : undefined,
        eq(inv.kind, "rechnung"),
        sql`${inv.id} not in (${cancelledIds})`,
      ),
    );
  // Ohne eigene Bestätigung (Rechnung am Angebot) sperrt jede; neben einer anderen nur, was sich mit ihr überschneidet (#3182)
  const blocking = exceptConfirmationId
    ? await overlappingConfirmations(quoteId, exceptConfirmationId, [...new Set(rows.map((r) => r.id))], { finalOnly: false }, q)
    : null;
  const row = rows.find((r) => !blocking || blocking.includes(r.id));
  return row
    ? `Zur Auftragsbestätigung ${row.confirmation} gibt es schon ${row.number ? `Rechnung ${row.number}` : "einen Rechnungsentwurf"}; weitere Rechnungen bitte an der Auftragsbestätigung erstellen.`
    : null;
}

/**
 * Beim Festschreiben (#2828): Ein Angebot rechnet entweder am Angebot oder über seine Auftragsbestätigung ab. Die Prüfungen beim
 * Anlegen sehen weder Ersatzrechnungen noch Abschläge von Hand noch ältere Entwürfe; hier zählt, was auf dem anderen Weg schon
 * festgeschrieben und nicht storniert ist. Die Angebote sind gesperrt (quotesTouching nennt auch das der Bestätigung).
 */
export async function otherBillingPathIssues(invoice: { id: string; kind: string; quoteId: string | null }, q: Db | Tx): Promise<string[]> {
  if (invoice.kind !== "rechnung") return [];
  const inv = schema.invoices;
  const oc = schema.orderConfirmations;
  const fest = and(ne(inv.id, invoice.id), eq(inv.kind, "rechnung"), eq(inv.status, "final"), sql`${inv.id} not in (${cancelledIds})`);
  // Über Lieferscheine (#3546) können es mehrere Bestätigungen sein
  for (const confirmationId of await confirmationsOfInvoice(q, invoice.id)) {
    // Auch ältere Rechnungen ohne quote_id, die nur über quotes.invoice_id am Angebot hängen
    const [row] = await q
      .select({ number: inv.number })
      .from(inv)
      .innerJoin(oc, or(eq(oc.quoteId, inv.quoteId), sql`${inv.id} = (select invoice_id from quotes where id = ${oc.quoteId})`))
      .where(and(eq(oc.id, confirmationId), fest))
      .limit(1);
    if (row) return [`Das Angebot zur Auftragsbestätigung ist schon am Angebot abgerechnet (Rechnung ${row.number})`];
    // Eine andere Bestätigung desselben Angebots, die sich mit dieser überschneidet, ist eine neue Fassung derselben Bestellung
    const others = await q
      .select({ id: oc.id, quoteId: oc.quoteId, number: inv.number, confirmation: oc.number })
      .from(inv)
      .innerJoin(oc, billsConfirmation(sql`order_confirmations.id`))
      .where(and(ne(oc.id, confirmationId), sql`${oc.quoteId} = (select quote_id from order_confirmations where id = ${confirmationId})`, fest));
    const quoteId = others[0]?.quoteId;
    if (quoteId) {
      const blocking = await overlappingConfirmations(
        quoteId,
        confirmationId,
        [...new Set(others.map((o) => o.id))],
        { finalOnly: true, invoiceId: invoice.id },
        q,
      );
      const other = others.find((o) => blocking.includes(o.id));
      if (other) return [`Das Angebot ist schon über die Auftragsbestätigung ${other.confirmation} abgerechnet (Rechnung ${other.number})`];
    }
  }
  if (invoice.quoteId) {
    const [row] = await q
      .select({ number: inv.number, confirmation: oc.number })
      .from(inv)
      .innerJoin(oc, billsConfirmation(sql`order_confirmations.id`))
      .where(and(eq(oc.quoteId, invoice.quoteId), fest))
      .limit(1);
    if (row) return [`Das Angebot ist schon über die Auftragsbestätigung ${row.confirmation} abgerechnet (Rechnung ${row.number})`];
  }
  return [];
}

/** Angebot einer Rechnung: über invoices.quote_id oder (ältere Rechnungen aus dem Angebot) über quotes.invoice_id */
export async function quoteOfInvoice(invoiceId: string, quoteId: string | null): Promise<{ id: string; number: string | null } | null> {
  const [quote] = await db
    .select({ id: schema.quotes.id, number: schema.quotes.number })
    .from(schema.quotes)
    .where(quoteId ? or(eq(schema.quotes.id, quoteId), eq(schema.quotes.invoiceId, invoiceId)) : eq(schema.quotes.invoiceId, invoiceId));
  return quote ?? null;
}
