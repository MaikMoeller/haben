import type { Kontenrahmen } from "@haben/core";
import { and, eq, inArray } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { anhaengen, BLOCK, bloecke, buchungen, buchungenJe, offenerPosten, type Buchung, type Zeile } from "./euer-journal-buchungen.ts";

async function ausgleichsIds(q: Db | Tx, invoiceIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  for (const block of bloecke(invoiceIds)) {
    const rows = await Promise.all(
      [schema.allocations, schema.writeOffs, schema.cashEntries].map((t) =>
        q.select({ id: t.id, invoiceId: t.invoiceId }).from(t).where(inArray(t.invoiceId, block)),
      ),
    );
    for (const r of rows.flat()) if (r.invoiceId) anhaengen(result, r.invoiceId, r.id);
  }
  return result;
}

/** Fasst Rechnungen zu Gruppen mit zusammen höchstens BLOCK Ausgleichs-IDs (eine größere Rechnung bildet eine eigene) */
function gruppen(ids: Map<string, string[]>): string[][] {
  const result: { rechnungen: string[]; anzahl: number }[] = [];
  for (const [invoiceId, quelle] of ids) {
    const gruppe = result.at(-1);
    if (!gruppe || gruppe.anzahl + quelle.length > BLOCK) {
      result.push({ rechnungen: [invoiceId], anzahl: quelle.length });
    } else {
      gruppe.rechnungen.push(invoiceId);
      gruppe.anzahl += quelle.length;
    }
  }
  return result.map(({ rechnungen }) => rechnungen);
}

/** Position der Buchungen im Audit-Log (ID des INSERT) */
async function positionen(q: Db | Tx, ids: string[]): Promise<Map<string | null, number>> {
  const log = schema.auditLog;
  const result = new Map<string | null, number>();
  for (const block of bloecke(ids))
    for (const r of await q
      .select({ rowId: log.rowId, id: log.id })
      .from(log)
      .where(and(eq(log.tableName, "journal_entries"), eq(log.action, "INSERT"), inArray(log.rowId, block))))
      result.set(r.rowId, r.id);
  return result;
}

/**
 * Je Rechnung alle Buchungen, die sie ausgleichen (auch aus anderen Jahren), in der Reihenfolge, in der sie entstanden
 * sind: nach der Position im Audit-Log, nicht nach Datum. Danach richtet sich der gespeicherte Anteil jeder Zahlung
 * (settlementTaxShares gegen alles bis dahin Erfasste); Zahlung und Ausbuchung einer Transaktion haben dasselbe created_at.
 * Rechnungen ohne solche Buchungen fehlen in der Map.
 */
export async function ausgleichsBuchungenJe(q: Db | Tx, invoiceIds: string[]): Promise<Map<string, Buchung[]>> {
  const ids = await ausgleichsIds(q, [...new Set(invoiceIds)]);
  const rechnungVon = new Map([...ids].flatMap(([invoiceId, quelle]) => quelle.map((id): [string, string] => [id, invoiceId])));
  const gefunden = new Map<string, Buchung[]>();
  const e = schema.journalEntries;
  // Alle Ausgleiche einer Rechnung in derselben Abfrage: so bleibt ihre Reihenfolge nach Datum wie mit einer Abfrage je
  // Rechnung. Mit der Herkunft, damit der Index journal_entries_source (source_type, source_id) greift.
  for (const gruppe of gruppen(ids)) {
    const quelle = gruppe.flatMap((invoiceId) => ids.get(invoiceId)!);
    for (const b of await buchungen(q, and(inArray(e.sourceType, ["allocation", "ausbuchung", "kasse"]), inArray(e.sourceId, quelle))))
      anhaengen(gefunden, rechnungVon.get(b.sourceId)!, b);
  }
  const position = await positionen(
    q,
    [...gefunden.values()].flatMap((liste) => liste.map((b) => b.id)),
  );
  const result = new Map<string, Buchung[]>();
  for (const [invoiceId, liste] of gefunden) {
    for (const b of liste) b.position = position.get(b.id);
    if (liste.length < 2) {
      result.set(invoiceId, liste);
      continue;
    }
    // Ohne Eintrag im Audit-Log (nicht vorgesehen) bleibt die Reihenfolge nach Datum
    const index = new Map(liste.map((b, i) => [b.id, i]));
    result.set(
      invoiceId,
      [...liste].sort((a, b) => (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity) || index.get(a.id)! - index.get(b.id)!),
    );
  }
  return result;
}

/**
 * Eine Verrechnung aus Sicht der EÜR (#877): der mit dieser Rechnung verrechnete Betrag, die Zeilen der Gegenrechnung und
 * die Position der eigenen Buchung im Audit-Log.
 */
export interface Verrechnung {
  /** Zeile in invoice_settlements */
  id: string;
  /** Bei einer Aufhebung die Zeile der Verrechnung, die sie aufhebt; ab ihrer Position mindert jene den Mix nicht mehr */
  hebtAuf?: string;
  kontenrahmen: Kontenrahmen;
  /** Zeilen der Gegenrechnung ohne ihren offenen Posten */
  zeilen: Zeile[];
  /** Offener Posten der Gegenrechnung (Soll − Haben, bei einer Korrektur negativ) */
  gesamt: number;
  /** Verrechneter Betrag, positiv */
  betrag: number;
  position: number;
}

/**
 * Verrechnungen je Rechnung (#274, #877): je Aufrechnung mit einer Gegenrechnung der Betrag und die Zeilen der
 * Gegenrechnung, dazu je Aufhebung ein Eintrag mit `hebtAuf`: Ab ihrer Position mindert die aufgehobene Verrechnung den
 * Mix nicht mehr, eine Zahlung davor bleibt beim damaligen Rest. Dazu die Position der Buchung im Audit-Log, damit die EÜR
 * sie zwischen die Zahlungen stellt: Der Bankabgleich
 * rechnet beim Buchen, eine Zahlung vor der Verrechnung verteilt sich deshalb über die volle Rechnung, eine danach nur über
 * den Rest (Befund 3 im Review zu #877).
 */
export async function verrechnungenJeRechnung(q: Db | Tx, invoiceIds: string[], mitKostenstellen = false): Promise<Map<string, Verrechnung[]>> {
  const result = new Map<string, Verrechnung[]>();
  if (invoiceIds.length === 0) return result;
  const s = schema.invoiceSettlements;
  const zeilen: { id: string; invoiceId: string; counterInvoiceId: string; amount: number; reversesId: string | null }[] = [];
  for (const block of bloecke([...new Set(invoiceIds)]))
    zeilen.push(
      ...(await q
        .select({ id: s.id, invoiceId: s.invoiceId, counterInvoiceId: s.counterInvoiceId, amount: s.amount, reversesId: s.reversesId })
        .from(s)
        .where(inArray(s.invoiceId, block))),
    );
  const offen = zeilen.filter((z) => z.amount > 0 && !z.reversesId);
  if (offen.length === 0) return result;
  // Eine Aufhebung hebt genau ihre ursprüngliche Zeile auf, und zwar ab ihrer eigenen Position
  const offenIds = new Set(offen.map((z) => z.id));
  const aufhebungen = zeilen.filter((z) => z.reversesId && offenIds.has(z.reversesId));
  const e = schema.journalEntries;
  const gebucht = await buchungen(
    q,
    and(
      eq(e.sourceType, "verrechnung"),
      inArray(
        e.sourceId,
        [...offen, ...aufhebungen].map((z) => z.id),
      ),
    ),
  );
  const position = await positionen(
    q,
    gebucht.map((b) => b.id),
  );
  const gegen = await buchungenJe(q, "invoice", [...new Set(offen.map((z) => z.counterInvoiceId))], { mitKostenstellen });
  const stelle = (id: string) => {
    const buchung = gebucht.find((b) => b.sourceId === id);
    return buchung ? (position.get(buchung.id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
  };
  for (const z of offen) {
    const gegenbuchungen = gegen.get(z.counterInvoiceId) ?? [];
    const kontenrahmen = gegenbuchungen[0]?.kontenrahmen;
    if (!kontenrahmen) continue;
    const alle = gegenbuchungen.flatMap((b) => b.zeilen);
    const gesamt = alle.filter((x) => offenerPosten(kontenrahmen, x)).reduce((sum, x) => sum + x.debit - x.credit, 0);
    if (gesamt === 0) continue;
    const liste = result.get(z.invoiceId) ?? [];
    const v: Verrechnung = {
      id: z.id,
      kontenrahmen,
      zeilen: alle.filter((x) => !offenerPosten(kontenrahmen, x)),
      gesamt,
      betrag: z.amount,
      position: stelle(z.id),
    };
    liste.push(v);
    for (const a of aufhebungen.filter((x) => x.reversesId === z.id)) liste.push({ ...v, id: a.id, hebtAuf: z.id, position: stelle(a.id) });
    result.set(z.invoiceId, liste);
  }
  return result;
}
