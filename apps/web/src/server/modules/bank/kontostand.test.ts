import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Belegter Bankstand zur Eröffnung (#418)", () => {
  let sql: postgres.Sql;
  let konto: string;
  let stand: typeof import("./kontostand.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    stand = await import("./kontostand.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate bank_accounts cascade`;
    const [k] = await sql`insert into bank_accounts(name,iban) values('Musterbank','DE89370400440532013000') returning id`;
    konto = k!.id;
  });
  async function auszug(von: string, bis: string, anfang: number | null) {
    await sql`insert into bank_imports(bank_account_id,filename,sha256,format,added,skipped,period_from,period_to,opening_balance)
    values(${konto},'Muster.xml',${crypto.randomUUID()},'camt053',0,0,${von},${bis},${anfang})`;
  }
  async function umsatz(tag: string, betrag: number) {
    await sql`insert into bank_transactions(bank_account_id,import_id,booking_date,amount,dedup_hash) values(${konto},(select id from bank_imports where bank_account_id=${konto} order by created_at,id limit 1),${tag},${betrag},${crypto.randomUUID()})`;
  }
  it("schätzt keinen Stand ohne Auszug", async () => {
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toMatchObject({ stand: null, grund: expect.stringContaining("keinen Kontoauszug") });
  });
  it("verwendet den belegten Anfangssaldo des ersten Tags in Haben", async () => {
    await auszug("2027-01-01", "2027-01-31", 42_424);
    await umsatz("2027-01-02", 10_000);
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toEqual({ stand: 42_424, grund: null });
  });
  it("rechnet nur Umsätze bis zum Stichtag auf den Anfangssaldo", async () => {
    await auszug("2026-12-01", "2027-01-31", 100_000);
    await umsatz("2026-12-15", 20_000);
    await umsatz("2026-12-31", -3_000);
    await umsatz("2027-01-01", 99_999);
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toEqual({ stand: 117_000, grund: null });
  });
  it("nimmt einen unterbrochenen Auszugszeitraum nicht als vollständigen Stand", async () => {
    await auszug("2026-10-01", "2026-10-31", 100_000);
    await auszug("2026-12-01", "2026-12-31", 100_000);
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toMatchObject({ stand: null, grund: expect.stringContaining("fehlt die Zeit") });
  });
  it("verlangt einen Anfangssaldo und vollständige zeitliche Abdeckung", async () => {
    await auszug("2026-12-01", "2026-12-31", null);
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toMatchObject({ stand: null, grund: expect.stringContaining("keinen Anfangssaldo") });
  });
  it("verwendet keine erst später beginnenden Auszüge", async () => {
    await auszug("2027-02-01", "2027-02-28", 100_000);
    expect(await stand.kontoStandAm(konto, "2026-12-31")).toMatchObject({ stand: null, grund: expect.stringContaining("erst ab") });
  });
});
