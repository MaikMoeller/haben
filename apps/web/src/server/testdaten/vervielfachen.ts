import type postgres from "postgres";

/*
 * Vervielfacht die Testdaten aus anlegen.ts zu einem großen Bestand, für den Lasttest (lasttest.ts): `rechnungen` bezahlte
 * Rechnungen, ebenso viele bezahlte Belege, viermal so viele Umsätze, dazu je Vorlage OFFEN offene. Kopiert die Zeilen in der
 * Datenbank ohne Trigger und Fremdschlüssel; über die Module dauerte es wegen der PDFs zu lange. Nur neue Zuordnungen
 * laufen über den Schreiber der App. Den Kopien fehlen deshalb Siegel und Änderungsprotokoll: nur für eine Datenbank, die danach
 * gelöscht wird.
 */

/** So viele Kopien je Vorlage bleiben offen: unbezahlte Rechnungen, ungeprüfte Belege, Umsätze ohne Zuordnung */
export const OFFEN = 250;

/** Kennung der Kopie `n`: überall dieselbe, wo die Vorlage dieselbe Kennung hat */
const kopie = (spalte: string) => `md5(v.${spalte}::text || ':' || n)::uuid`;
/** Verteilt auf die letzten drei Jahre */
const frueher = (spalte: string) => `(v.${spalte} - (n % 1000))::date`;
const mitNummer = (spalte: string) => `v.${spalte} || '-' || n`;

const BEZAHLT = "select invoice_id from allocations where invoice_id is not null";
const GEBUCHT = "select id from documents where status = 'gebucht'";
const FEST = "select id from invoices where status = 'final'";
/** Umsätze der Vorlage, die weder eine Rechnung noch einen gebuchten Beleg zahlen: daraus werden Privatentnahmen */
const PRIVAT = `not exists (select from allocations a where a.transaction_id = v.id) and not exists (select from documents d where d.status = 'gebucht' and d.gross = -v.amount)`;

/** `werte`: die Spalten, die in der Kopie anders sind; `nur`: welche Zeilen der Vorlage und Kopien `n` (bis `$n` je Rechnung) */
type Tabelle = { name: string; werte: Record<string, string>; nur: string };

const rechnungsteil = (spalte: string) => `v.${spalte} in (${FEST}) and n <= $n and (n <= ${OFFEN} or v.${spalte} in (${BEZAHLT}))`;
const belegteil = (spalte: string) => `n <= $n and (n <= ${OFFEN} or v.${spalte} in (${GEBUCHT}))`;

// Von den Teilen zum Ganzen: Die Bedingungen lesen Rechnungen, Belege und Zuordnungen der Vorlage, nicht schon deren Kopien
const TABELLEN: readonly Tabelle[] = [
  { name: "invoice_lines", werte: { id: kopie("id"), invoice_id: kopie("invoice_id") }, nur: rechnungsteil("invoice_id") },
  { name: "invoice_taxes", werte: { invoice_id: kopie("invoice_id") }, nur: rechnungsteil("invoice_id") },
  { name: "document_amounts", werte: { id: kopie("id"), document_id: kopie("document_id") }, nur: belegteil("document_id") },
  { name: "document_splits", werte: { id: kopie("id"), document_id: kopie("document_id") }, nur: belegteil("document_id") },
  {
    name: "journal_lines",
    werte: { id: kopie("id"), entry_id: kopie("entry_id") },
    nur: `n <= $n and (n <= ${OFFEN} or v.entry_id in (select id from journal_entries where source_type <> 'invoice' or source_id in (${BEZAHLT})))`,
  },
  {
    name: "journal_entries",
    werte: { id: kopie("id"), source_id: kopie("source_id"), date: frueher("date") },
    nur: `n <= $n and (n <= ${OFFEN} or v.source_type <> 'invoice' or v.source_id in (${BEZAHLT}))`,
  },
  {
    name: "bank_transactions",
    werte: {
      id: kopie("id"),
      booking_date: frueher("booking_date"),
      value_date: frueher("value_date"),
      dedup_hash: mitNummer("dedup_hash"),
      purpose: mitNummer("purpose"),
      amount: `case when ${PRIVAT} then v.amount - n else v.amount end`,
    },
    nur: `n <= $n or ${PRIVAT}`,
  },
  {
    name: "allocations",
    werte: {
      id: kopie("id"),
      transaction_id: kopie("transaction_id"),
      invoice_id: kopie("invoice_id"),
      document_id: kopie("document_id"),
      split_id: kopie("split_id"),
      date: frueher("date"),
    },
    nur: "n <= $n",
  },
  {
    name: "invoices",
    werte: {
      id: kopie("id"),
      number: mitNummer("number"),
      number_counter: "v.number_counter + n * 1000",
      ...Object.fromEntries(["issue_date", "due_date", "service_from", "service_to", "service_date"].map((s) => [s, frueher(s)])),
    },
    nur: rechnungsteil("id"),
  },
  {
    name: "documents",
    werte: {
      id: kopie("id"),
      sha256: "encode(sha256((v.sha256 || n)::bytea), 'hex')",
      invoice_number: mitNummer("invoice_number"),
      document_date: frueher("document_date"),
      due_date: frueher("due_date"),
      recurring_document_id: "null",
      recurring_period: "null",
    },
    nur: belegteil("id"),
  },
];

/** Die Umsätze ab der Kopie OFFEN mit ihrem Ziel: der Zahlung ihr Beleg, den übrigen „Privat“ */
const ZUZUORDNEN = `
  select t.id as "transactionId", case when d.id is null then 'privat' else 'document' end as kind, md5(d.id::text || ':' || n)::uuid as "documentId", t.amount::int as amount
  from vorlage_umsaetze v
  cross join generate_series(${OFFEN + 1}, $m) n
  join bank_transactions t on t.id = ${kopie("id")}
  left join documents d on d.id = v.beleg`;
type Zuordnung = { transactionId: string; kind: "privat" | "document"; documentId: string | null; amount: number };

/** Schreibt neue Zuordnungen wie die App über den gemeinsamen Schreiber der Zahlungen (settlement-store.ts) */
async function zuordnen(zuordnungen: readonly Zuordnung[]) {
  // Erst hier laden: db/index.ts öffnet beim Import den Pool
  const { withActor } = await import("../db/actor.ts");
  const { insertAllocation } = await import("../modules/bank/index.ts");
  await withActor("Lasttest", async (tx) => {
    for (const zuordnung of zuordnungen) await insertAllocation(tx, zuordnung);
  });
}

/** Legt die Kopien an und gibt je Tabelle ihre Zahl zurück */
export async function vervielfachen(sql: postgres.Sql, rechnungen: number): Promise<Record<string, number>> {
  // Je `rechnungen` Umsätze zahlen Rechnungen und Belege, der Rest der vierfachen Zahl ist privat
  const grenzen = (text: string) => text.replaceAll("$n", String(rechnungen)).replaceAll("$m", String(rechnungen * 2));
  const { kopien, zuordnungen } = await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx.unsafe(`create temporary table vorlage_umsaetze on commit drop as
      select v.id, (select d.id from documents d where d.status = 'gebucht' and d.gross = -v.amount limit 1) as beleg
      from bank_transactions v where not exists (select from allocations a where a.transaction_id = v.id)`);
    const spalten = await tx<{ tabelle: string; name: string }[]>`
      select table_name as tabelle, column_name as name from information_schema.columns
      where table_schema = 'public' and is_generated = 'NEVER' and table_name in ${tx(TABELLEN.map((t) => t.name))}`;
    const kopiert: [string, number][] = [];
    for (const { name, werte, nur } of TABELLEN) {
      const namen = spalten.filter((s) => s.tabelle === name).map((s) => s.name);
      const { count } = await tx.unsafe(
        grenzen(`insert into "${name}" (${namen.map((s) => `"${s}"`).join(", ")})
          select ${namen.map((s) => werte[s] ?? `v."${s}"`).join(", ")} from "${name}" v, generate_series(1, $m) n where ${nur}`),
      );
      kopiert.push([name, count]);
    }
    return { kopien: Object.fromEntries(kopiert), zuordnungen: await tx.unsafe<Zuordnung[]>(grenzen(ZUZUORDNEN)) };
  });
  await zuordnen(zuordnungen);
  // Ohne frische Statistik plante PostgreSQL noch für die wenigen Zeilen der Vorlage
  await sql`analyze`;
  return kopien;
}
