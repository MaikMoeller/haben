import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Aufgeteilte Umsätze und das Bestätigen (#1631): Ist ein Teil schon zugeordnet, bucht der Vorschlag nur den Rest, nie den
 * ganzen Umsatz; dieselbe Buchung wie „Zuordnen“ in der Detailansicht.
 */
describe.skipIf(!testDatabaseUrl)("Vorschlag am Rest eines aufgeteilten Umsatzes (Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  let documents: typeof import("../belege/index.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    documents = await import("../belege/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: string, versteuerung: string) {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              ${versteuerung}, ${kontenrahmen}, 'einzelunternehmen', false)`;
    await sql`insert into bank_accounts (name, iban, purpose) values ('Girokonto', 'DE12120300001234567890', 'geschaeft')`;
  }

  /** Ein Ausgang von 100 €, davon 60 € schon als Privat zugeordnet */
  async function aufgeteilt(nummer: string) {
    const [konto] = await sql<{ id: string }[]>`select id from bank_accounts`;
    const [quelle] = await sql<{ id: string }[]>`
      insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped) values (${konto!.id}, ${nummer}, ${nummer}, 'dkb', 1, 0) returning id`;
    const [umsatz] = await sql<{ id: string }[]>`
      insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto!.id}, ${quelle!.id}, '2026-10-20', -10000, 'Papierhaus Nord GmbH', ${nummer}, ${nummer}) returning id`;
    await bank.allocate(actor, { kind: "privat", transactionId: umsatz!.id, amount: -60_00 });
    return umsatz!.id;
  }

  /** Ein gebuchter Beleg über 40 € brutto, genau der Rest */
  async function beleg(nummer: string) {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, ...new TextEncoder().encode(nummer)]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `${nummer}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Papierhaus Nord GmbH",
        supplierUstId: "",
        invoiceNumber: nummer,
        documentDate: "2026-10-15",
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 33_61, tax: 6_39 }],
      }),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  async function zeile(id: string) {
    const konten = await bank.listAccounts();
    const rows = await bank.listTransactions([konten[0]!.id], "alle", "");
    const { mitHinweisen } = await import("./umsatzauswahl.ts");
    return (await mitHinweisen(rows, await bank.openItems(), await bank.ownAccounts(), konten)).find((r) => r.id === id);
  }

  const alleBuchungen = async () => new Set((await sql<{ id: string }[]>`select id from journal_entries`).map((r) => r.id));
  async function neueZeilen(vorher: Set<string>) {
    const rows = await sql<{ id: string; zeilen: string }[]>`
      select e.id, string_agg(l.account || ':' || l.debit || ':' || l.credit, ' ' order by l.account, l.debit, l.credit) as zeilen
        from journal_entries e join journal_lines l on l.entry_id = e.id where e.source_type = 'allocation' group by e.id`;
    return rows.filter((r) => !vorher.has(r.id)).map((r) => r.zeilen);
  }

  it.each([
    ["SKR03", "soll", "1200"],
    ["SKR04", "soll", "1800"],
    ["SKR03", "ist", "1200"],
    ["SKR04", "ist", "1800"],
  ])("bestätigen bucht nur den Rest, wie Zuordnen von Hand (%s, %s-Versteuerung)", async (kontenrahmen, versteuerung, bankkonto) => {
    await firma(kontenrahmen, versteuerung);
    const eins = await aufgeteilt("PN-1001");
    const zwei = await aufgeteilt("PN-1002");
    const belegEins = await beleg("PN-1001");
    const belegZwei = await beleg("PN-1002");
    expect(await zeile(eins)).toMatchObject({
      amount: -100_00,
      open: -40_00,
      bestaetigung: { input: { kind: "document", documentId: belegEins, amount: -40_00 } },
    });

    const vorher = await alleBuchungen();
    await bank.bestaetigeVorschlaege(actor, [eins]);
    const bestaetigt = await neueZeilen(vorher);
    expect(bestaetigt.join(" ")).toContain(`${bankkonto}:0:4000`);

    const dazwischen = await alleBuchungen();
    await bank.allocate(actor, { kind: "document", transactionId: zwei, documentId: belegZwei, amount: -40_00 });
    expect(bestaetigt).toEqual(await neueZeilen(dazwischen));
    expect((await zeile(eins))?.open).toBe(0);
  });
});
