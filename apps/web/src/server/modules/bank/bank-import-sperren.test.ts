import { type EbTransaction, enableBankingStatement, type ParsedStatement, transactionHash } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { abrufNachVertrag } from "./vertrag-abruf.ts";

const fenster = { dateFrom: "2026-10-01", dateTo: "2026-10-31" };
const umsatz = (purpose: string, booking_date: string, credit_debit_indicator: "DBIT" | "CRDT" = "DBIT"): EbTransaction => ({
  transaction_amount: { currency: "EUR", amount: "49.99" },
  credit_debit_indicator,
  status: "BOOK",
  booking_date,
  remittance_information: [purpose],
});

describe.skipIf(!testDatabaseUrl)("Sperrreihenfolge beim Bankimport (Postgres)", () => {
  let sql: postgres.Sql;
  let datenbank: typeof import("../../db/index.ts");
  let bank: typeof import("./index.ts");
  let vertrag: typeof import("./import-batch.ts");
  let neutralisierung: typeof import("./neutralisierung.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    datenbank = await import("../../db/index.ts");
    bank = await import("./index.ts");
    vertrag = await import("./import-batch.ts");
    neutralisierung = await import("./neutralisierung.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
    await datenbank?.closeDatabase();
  });

  async function warteAufSperre(sperrenderPid: number) {
    for (let versuch = 0; versuch < 100; versuch++) {
      const [wartend] = await sql<{ pid: number }[]>`select pid from pg_stat_activity where ${sperrenderPid} = any(pg_blocking_pids(pid))`;
      if (wartend) return wartend.pid;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Die erwartete Sperrwartezeit auf Prozess ${sperrenderPid} ist ausgeblieben.`);
  }

  /**
   * Speichert einen Abruf, während jemand die ersten beiden Umsätze verrechnet. Eine Sperre auf dem dritten hält den Abruf an, der die
   * beiden davor schon gesperrt hat; die Verrechnung wartet wiederum auf den Abruf. Liefert die Fehler beider Vorgänge.
   */
  async function parallelZurVerrechnung([transactionId, counterTransactionId, gesperrt]: string[], speichern: () => Promise<unknown>) {
    const pausierer = (await import("postgres")).default(testDatabaseUrl!, { max: 1 });
    const parallel: Promise<unknown>[] = [];
    try {
      await pausierer.begin(async (sitzung) => {
        const [session] = await sitzung<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await sitzung`select id from bank_transactions where id = ${gesperrt!} for update`;
        const abrufErgebnis = speichern();
        parallel.push(abrufErgebnis);
        void abrufErgebnis.catch(() => {});
        const abrufPid = await warteAufSperre(session!.pid);
        const verrechnung = neutralisierung.neutralizeTransactions("test", {
          transactionId: transactionId!,
          counterTransactionId: counterTransactionId!,
          note: "Kartenverifizierung aufgehoben",
        });
        parallel.push(verrechnung);
        void verrechnung.catch(() => {});
        await warteAufSperre(abrufPid);
      });
    } finally {
      await pausierer.end();
    }
    const ergebnisse = await Promise.allSettled(parallel);
    return ergebnisse.flatMap((ergebnis) => {
      if (ergebnis.status === "fulfilled") return [];
      const cause = ergebnis.reason?.cause ?? ergebnis.reason;
      return [cause?.code ?? cause?.message];
    });
  }

  function abruf(iban: string, art: "mit Quellenbindung" | "ohne Quellenbindung", transactions: EbTransaction[]) {
    const fetchId = crypto.randomUUID();
    const statement = enableBankingStatement({ account: { uid: art, account_id: { iban } }, transactions, balances: [], ...fenster });
    const source = { filename: fetchId, sha256: fetchId };
    const { input } = abrufNachVertrag({
      identificationHash: art,
      transactions,
      balances: [],
      ...fenster,
      now: new Date("2026-10-31T12:00:00Z"),
      fetchId,
      statement,
      source,
    });
    const speichern = () =>
      datenbank.db.transaction((tx) => (art === "mit Quellenbindung" ? vertrag.storeBatch(tx, input, null) : bank.storeStatement(tx, statement, source, null)));
    return { statement, source, speichern };
  }

  it.each(["mit Quellenbindung", "ohne Quellenbindung"] as const)(
    "verrechnet zwei Tage ohne Deadlock parallel zu einem Abruf %s",
    async (art) => {
      const mitQuelle = art === "mit Quellenbindung";
      const iban = mitQuelle ? "DE89370400440532013000" : "DE44500105175407324931";
      const { accountId } = await abruf(iban, art, []).speichern();
      const [importiert] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
        values (${accountId}, 'Bestand', 'bestand', 'enablebanking', 3, 0) returning id`;
      const belastung = umsatz("Kartenverifizierung ABC", "2026-10-05");
      const gutschrift = umsatz("Gegenbuchung ABC", "2026-10-06", "CRDT");
      const andereGutschrift = umsatz("Andere Gutschrift", "2026-10-06", "CRDT");
      const ids = [1, 2, 3].map((i) => `00000000-0000-4000-8000-0000000000${mitQuelle ? 1 : 2}${i}`);
      const bestand = abruf(iban, art, [belastung, gutschrift, andereGutschrift]).statement.transactions;
      for (const [index, zeile] of bestand.entries()) {
        await sql`insert into bank_transactions (id, bank_account_id, import_id, booking_date, amount, purpose, dedup_hash)
          values (${ids[index]!}, ${accountId}, ${importiert!.id}, ${zeile.bookingDate}, ${zeile.amount}, ${zeile.purpose}, ${transactionHash(zeile, 0)})`;
      }

      const folgeabruf = abruf(iban, art, [belastung, umsatz("Supermarkt", "2026-10-06")]);
      const fehler = await parallelZurVerrechnung(ids, folgeabruf.speichern);
      expect(fehler).toEqual([]);
      const beobachtet = await sql`select t.transaction_id as id from bank_import_transactions t join bank_imports i on i.id = t.bank_import_id
        where i.bank_account_id = ${accountId} and i.filename = ${folgeabruf.source.filename}`;
      expect(beobachtet.map(({ id }) => id)).toEqual([ids[0]]);
    },
    30_000,
  );

  const zeile = (bookingDate: string, purpose: string, amount = 10_00) => ({ bookingDate, amount, currency: "EUR", counterpartyName: "", purpose });

  /** Konto mit Umsätzen aus einem früheren FinTS-Abruf, mit aufsteigenden Kennungen; `speichern` ist der nächste Abruf */
  async function fintsKonto(iban: string, nummer: number, bestand: ReturnType<typeof zeile>[], geliefert: ReturnType<typeof zeile>[]) {
    const [konto] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Girokonto', ${iban}) returning id`;
    const [importiert] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'Bestand', 'bestand', 'fints', ${bestand.length}, 0) returning id`;
    const ids = bestand.map((_, i) => `00000000-0000-4000-8000-0000000000${nummer}${i + 1}`);
    for (const [index, alt] of bestand.entries()) {
      await sql`insert into bank_transactions (id, bank_account_id, import_id, booking_date, amount, purpose, dedup_hash)
        values (${ids[index]!}, ${konto!.id}, ${importiert!.id}, ${alt.bookingDate}, ${alt.amount}, ${alt.purpose}, ${transactionHash(alt, 0)})`;
    }
    const transactions = geliefert.map((neu, index) => ({ ...neu, index }));
    const statement: ParsedStatement = {
      format: "fints",
      accountIban: iban,
      currency: "EUR",
      periodFrom: "2026-10-14",
      periodTo: "2026-10-22",
      transactions,
      warnings: [],
    };
    const speichern = () => datenbank.db.transaction((tx) => bank.storeStatement(tx, statement, { filename: "Abruf", sha256: "abruf" }, konto!.id));
    const verdacht = async () => {
      const paare = await sql<{ weicht: string }[]>`select d.transaction_id as weicht from bank_duplicate_reviews d
        join bank_transactions t on t.id = d.transaction_id where t.bank_account_id = ${konto!.id} order by 1`;
      return paare.map(({ weicht }) => weicht);
    };
    return { ids, speichern, verdacht };
  }

  it("verrechnet ohne Deadlock parallel zu einem FinTS-Abruf, der die Umsätze einen Tag später liefert", async () => {
    const bestand = [zeile("2026-10-19", "Eins"), zeile("2026-10-19", "Erstattung", -10_00), zeile("2026-10-19", "Drei")];
    // Der dritte zuerst: ohne eigene Sperre griffe der Abruf erst nach dem Änderungsprotokoll auf den ersten zu
    const { ids, speichern, verdacht } = await fintsKonto("DE02120300000000202051", 3, bestand, [zeile("2026-10-20", "Drei"), zeile("2026-10-20", "Eins")]);
    expect(await parallelZurVerrechnung(ids, speichern)).toEqual([]);
    expect(await verdacht()).toEqual([ids[0], ids[2]]);
  }, 30_000);

  it("behält beim FinTS-Abruf einen Umsatz, der währenddessen zugeordnet wird", async () => {
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform, kleinunternehmer)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist', 'einzelunternehmen', false)`;
    const { ids, speichern, verdacht } = await fintsKonto("DE12500105170648489890", 4, [zeile("2026-10-19", "Eins")], [zeile("2026-10-20", "Eins")]);
    const zuordnung = (await import("postgres")).default(testDatabaseUrl!, { max: 1 });
    const parallel: Promise<unknown>[] = [];
    try {
      await zuordnung.begin(async (sitzung) => {
        const [session] = await sitzung<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await sitzung`select id from bank_transactions where id = ${ids[0]!} for update`;
        const abrufErgebnis = speichern();
        parallel.push(abrufErgebnis);
        void abrufErgebnis.catch(() => {});
        await warteAufSperre(session!.pid);
        await sitzung`insert into allocations (transaction_id, kind, amount) values (${ids[0]!}, 'privat', 1000)`;
      });
    } finally {
      await zuordnung.end();
    }
    await Promise.all(parallel);
    const [neu] = await sql<{ id: string }[]>`select t.id from bank_transactions t join bank_transactions alt on alt.bank_account_id = t.bank_account_id
      where alt.id = ${ids[0]!} and t.id <> alt.id`;
    expect(await verdacht()).toEqual([neu!.id]);
  }, 30_000);
});
