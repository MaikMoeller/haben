import { ACCOUNTS, DARLEHEN_TEIL_KEYS, type DarlehenTeil, type Kontenrahmen, zinsElternDesDarlehens } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Die Auswahl beim Buchen nennt je Teil der Rate das Konto (#4566): Es muss das sein, auf das die Zuordnung danach bucht. */

describe.skipIf(!testDatabaseUrl)("Konto je Teil einer Darlehensrate (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const bedingungen = { lender: "bank", term: "ohne", purpose: "betrieb" } as const;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: Kontenrahmen) {
    await leeren(sql)`truncate allocations, loans, own_accounts, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      year_closings, company cascade`;
    await sql`insert into company (id, name, rechtsform, kontenrahmen, versteuerung, taetigkeit, einkunftsart)
      values (1, 'Nordlicht Software', 'einzelunternehmen', ${kontenrahmen}, 'ist', 'Werkstatt', 'gewerbe')`;
    await bank.createAccount(actor, { name: "Girokonto", iban: "DE02120300000000202051", purpose: "geschaeft" });
  }

  const darlehen = (interestOwnAccountId: string | null = null) =>
    bank.createLoan(actor, { ...bedingungen, name: "Hausbank", openingBalance: 25_000_00, openingDate: "2026-01-01", interestOwnAccountId });

  /** Bucht einen Teil und nennt das Konto neben der Bank */
  async function gebucht(kontenrahmen: Kontenrahmen, loanId: string, part: DarlehenTeil) {
    const amount = part === "auszahlung" ? 100_00 : -100_00;
    const [konto] = await sql<{ id: string }[]>`select id from bank_accounts`;
    const purpose = `Darlehen ${part}`;
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto!.id,
      bookingDate: "2026-03-31",
      amount,
      counterpartyName: "Hausbank",
      purpose,
    });
    const [umsatz] = await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${purpose}`;
    await bank.allocate(actor, { kind: "darlehen", transactionId: umsatz!.id, amount, darlehen: { loanId, part } });
    const zeilen = await sql<{ account: string }[]>`
      select l.account from journal_lines l join journal_entries e on e.id = l.entry_id join allocations a on a.id::text = e.source_id::text
       where e.source_type = 'allocation' and a.transaction_id = ${umsatz!.id} and l.account <> ${ACCOUNTS[kontenrahmen].bank}`;
    return zeilen.map((z) => z.account);
  }

  const gezeigt = async (kontenrahmen: Kontenrahmen, id: string, interestOwnAccountId: string | null = null) =>
    (await bank.darlehenTeilKonten([{ id, ...bedingungen, interestOwnAccountId }], kontenrahmen)).get(id)!;

  it.each(["SKR03", "SKR04"] as const)("%s: Jeder Teil nennt das Konto, auf das er bucht", async (kontenrahmen) => {
    await firma(kontenrahmen);
    const id = await darlehen();
    const konten = await gezeigt(kontenrahmen, id);
    for (const teil of DARLEHEN_TEIL_KEYS) expect(await gebucht(kontenrahmen, id, teil), teil).toEqual([konten[teil]]);
  });

  it.each([
    ["SKR03", "2199", "SKR04"],
    ["SKR04", "7399", "SKR03"],
  ] as const)("%s: Zinsen nennen das eigene Zinskonto, nach einem Wechsel des Kontenrahmens wieder das übliche", async (kontenrahmen, account, anderer) => {
    await firma(kontenrahmen);
    const eltern = zinsElternDesDarlehens({ geber: "bank", laufzeit: "ohne", zweck: "betrieb" })!;
    const [zins] = await sql<{ id: string }[]>`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values (${kontenrahmen}, ${account}, 'Zinsen Hausbank', ${eltern}, ${actor}) returning id`;
    const id = await darlehen(zins!.id);
    expect((await gezeigt(kontenrahmen, id, zins!.id)).zins).toBe(account);
    expect(await gebucht(kontenrahmen, id, "zins")).toEqual([account]);
    expect(await gezeigt(anderer, id, zins!.id)).toEqual(await gezeigt(anderer, id));
  });
});
