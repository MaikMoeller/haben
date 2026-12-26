import type { KontoAbdeckung, OffeneVorgaenge } from "@haben/core";
import { and, eq, gte, inArray, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { bankAccountIncludedSql, bankNotPrivateMarkedSql, bankOpenAmountSql, echterImport } from "../../db/bank-open.ts";
import { inVorlageSql } from "../../db/vorlagegrundlage.ts";

/*
 * Was in einem Zeitraum noch offen ist (#1635), für die Vorprüfung der Voranmeldung und die BWA gleich gezählt; die Hinweise
 * daraus rechnet packages/core/src/vollstaendigkeit.ts.
 */

/** Offene Bankumsätze, Belege „neu“ und Rechnungsentwürfe von `start` bis vor `endeAusschl`; Belege ohne Datum zählen immer */
export async function offeneVorgaenge(start: string, endeAusschl: string, q: Db | Tx = db): Promise<OffeneVorgaenge> {
  const t = schema.bankTransactions;
  // Verrechnete Umsätze (#457) sind erledigt wie zugeordnete
  const [bank] = await q
    .select({
      eingaenge: sql<number>`count(*) filter (where ${t.amount} > 0)::int`,
      ausgaben: sql<number>`count(*) filter (where ${t.amount} < 0)::int`,
    })
    .from(t)
    .where(
      and(
        gte(t.bookingDate, start),
        lt(t.bookingDate, endeAusschl),
        sql`${bankOpenAmountSql} <> 0`,
        bankNotPrivateMarkedSql,
        bankAccountIncludedSql("bank_account_id"),
      ),
    );
  const d = schema.documents;
  const [belege] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(d)
    .where(
      and(
        ne(d.status, "gebucht"),
        or(and(gte(d.documentDate, start), lt(d.documentDate, endeAusschl)), isNull(d.documentDate)),
        // Vorlagegrundlagen bleiben `neu` und werden nie gebucht (#3298): Sie zählen nicht als offen
        sql`${d.abgelegtAm} is null and not ${inVorlageSql(d)}`,
      ),
    );
  const i = schema.invoices;
  const [entwuerfe] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(i)
    .where(and(eq(i.status, "draft"), gte(i.issueDate, start), lt(i.issueDate, endeAusschl)));
  return { ausgaben: bank?.ausgaben ?? 0, eingaenge: bank?.eingaenge ?? 0, belege: belege?.n ?? 0, rechnungsentwuerfe: entwuerfe?.n ?? 0 };
}

/** Das älteste Konto des Anbieters ohne ausgeschlossene: In dieses schreiben die Abrufe von Etsy und den Stores (abrufbaresKonto in bank/abruf-bindung.ts) */
const aeltestesKonto = (provider: SQL) => sql`(select b.id from ${schema.bankAccounts} b
  where b.purpose = 'zahlungsdienstleister' and b.provider = ${provider} and b.excluded_at is null order by b.created_at limit 1)`;

/**
 * Aktive wiederkehrende Rechnungen und Dauerbelege, deren Termin bis `bis` liegt und noch nicht angelegt ist. Der stündliche
 * Lauf legt sie an; übrig bleibt, was dabei gescheitert ist (last_error).
 */
export async function faelligeVorlagen(bis: string, q: Db | Tx = db): Promise<{ rechnungen: number; belege: number }> {
  const r = schema.recurringInvoices;
  const d = schema.recurringDocuments;
  return {
    rechnungen: await q.$count(r, and(eq(r.active, true), lte(r.nextDate, bis))),
    belege: await q.$count(d, and(eq(d.status, "aktiv"), lte(d.nextDate, bis))),
  };
}

/** Der früheste Tag mit einem Umsatz, Beleg, einer Rechnung oder Buchung; null in einer leeren Firma */
export async function ersterVorgang(q: Db | Tx = db): Promise<string | null> {
  const [row] = await q.execute<{ tag: string | null }>(sql`select least(
    (select min(date) from journal_entries), (select min(booking_date) from bank_transactions),
    (select min(document_date) from documents), (select min(issue_date) from invoices))::text as tag`);
  return row?.tag ?? null;
}

/**
 * Wie weit die Umsätze je Konto reichen: das späteste Ende eines Imports, der letzte Umsatz oder bei einem Abruf, wenn der
 * gelungen ist, je nachdem, was später ist. Der Abruf speichert als Ende nur seinen letzten Umsatz, ohne neue Umsätze gar keinen
 * Import (#2096):
 * - Zahlungsdienstleister mit Adapter (psp_connections) und Etsy: der Tag vor dem letzten Abruf, in Berlin.
 * - App Store: covered_to, das Ende des letzten Berichtsmonats, den der Abruf lückenlos geholt oder aufgegeben hat (stores/sync.ts;
 *   einen Monat ohne Bericht gibt er erst nach APPLE_GRACE_MONTHS auf). fetch_from taugt nicht, auch die Person wählt es.
 *   Google Play schreibt covered_to nicht und zählt nur mit seinen Berichten.
 * - Beide Stores buchen einmal im Monat (`monatlich`), ein Monat ohne Verkäufe hat keinen Bericht.
 *
 * Nach einem Fehler setzt der Zeitplan last_sync_at trotzdem, deshalb zählt ein Abruf nur ohne last_error. Ein neuer Zugang
 * danach, ein anderes Konto oder ein anderer Shop setzt last_sync_at zurück (speichereVerbindung, etsy/connections.ts,
 * stores/connections.ts).
 *
 * Ohne private und ausgeschlossene Konten, die nicht in die Auswertungen fließen; Rücklagekonten zählen mit, sie buchen auf
 * 1200/1800 und ihre Zinsen sind Betriebseinnahmen. Ohne stillgelegte Konten (#2899): Nach dem letzten Tag kommt nichts mehr,
 * und wer stilllegt, erklärt das Konto für vollständig. Ob der letzte Auszug importiert ist, prüft Haben nicht.
 */
export async function kontoAbdeckung(q: Db | Tx = db): Promise<KontoAbdeckung[]> {
  const a = schema.bankAccounts;
  return q
    .select({
      id: a.id,
      name: a.name,
      // Tabelle ausdrücklich nennen: in der Spaltenliste schreibt drizzle nur "id", das träfe in den Unterabfragen deren id
      bis: sql<string | null>`greatest(
        (select max(${schema.bankImports.periodTo}) from ${schema.bankImports} where ${schema.bankImports.bankAccountId} = ${a}.id and ${echterImport}),
        (select max(bt.booking_date) from bank_transactions bt where bt.bank_account_id = ${a}.id),
        (select max((c.last_sync_at at time zone 'Europe/Berlin')::date - 1) from psp_connections c
          where c.bank_account_id = ${a}.id and c.last_error is null),
        (select (e.last_sync_at at time zone 'Europe/Berlin')::date - 1 from ${schema.etsyConnections} e
          where e.last_error is null and ${a}.id = ${aeltestesKonto(sql`'etsy'`)}),
        (select s.covered_to from ${schema.storeConnections} s
          where s.store = 'appstore' and s.last_error is null and ${a}.id = ${aeltestesKonto(sql`'appstore'`)}))::text`,
      monatlich: sql<boolean>`${a.provider} is not null and ${inArray(a.provider, [...schema.STORES])}`,
    })
    .from(a)
    .where(and(isNull(a.excludedAt), isNull(a.closedOn), inArray(a.purpose, ["geschaeft", "steuer", "ruecklage", "kreditkarte", "zahlungsdienstleister"])))
    .orderBy(a.name);
}
