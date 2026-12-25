import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { amazonReport } from "../bank/test-amazon-report.ts";

describe.skipIf(!testDatabaseUrl)("Ausgeschlossene Amazon-Konten (Postgres)", () => {
  let amazon: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const marktplatz = "Amazon.de";
  const datei = { bytes: amazonReport({ settlementId: "S-DE", marketplace: marktplatz }), filename: "abrechnung.txt" };

  beforeAll(async () => {
    sql = await setupTestDb();
    amazon = await import("./index.ts");
    bank = await import("../bank/index.ts");
  }, 60_000);

  beforeEach(() => leeren(sql)`truncate bank_accounts cascade`);
  afterAll(() => sql?.end());

  async function ausgeschlossenesKonto() {
    const konto = await bank.createProviderAccount(actor, { name: "Amazon alt", provider: "amazon", marketplace: marktplatz });
    await bank.excludeAccount(actor, konto.id);
    return konto;
  }

  it("ordnet den Dateiimport ohne Kontowahl dem einzigen aktiven Konto des Marktplatzes zu", async () => {
    const alt = await ausgeschlossenesKonto();
    const aktiv = await bank.createProviderAccount(actor, { name: "Amazon aktiv", provider: "amazon", marketplace: marktplatz });
    await expect(bank.importStatement(actor, datei, null)).resolves.toMatchObject({ accountId: aktiv.id, added: 3 });
    expect(await sql`select distinct bank_account_id from bank_transactions`).toEqual([{ bank_account_id: aktiv.id }]);
    await expect(bank.importStatement(actor, datei, alt.id)).rejects.toThrow(/Konto Amazon alt ist ausgeschlossen/);
  });

  it("meldet ein ausschließlich ausgeschlossenes Konto wie einen Marktplatz ohne Konto", async () => {
    await ausgeschlossenesKonto();
    await expect(bank.importStatement(actor, datei, null)).rejects.toThrow(/kein Amazon-Konto für Amazon\.de/);
    expect(await sql`select id from bank_transactions`).toEqual([]);
  });

  it("nimmt den Dateiimport ohne Kontowahl in das private Amazon-Konto des Marktplatzes, wenn es das einzige ist (#2864)", async () => {
    const privat = await bank.createProviderAccount(actor, { name: "Amazon privat", provider: "amazon", marketplace: marktplatz });
    await bank.updateAccount(actor, { id: privat.id, name: "Amazon privat", purpose: "privat" });
    await expect(bank.importStatement(actor, datei, null)).resolves.toMatchObject({ accountId: privat.id, added: 3 });
    expect(await sql`select id from allocations`).toEqual([]);
  });

  it("fragt nach dem Konto, wenn es zum Marktplatz ein betriebliches und ein privates gibt (#2864)", async () => {
    const privat = await bank.createProviderAccount(actor, { name: "Amazon privat", provider: "amazon", marketplace: marktplatz });
    await bank.updateAccount(actor, { id: privat.id, name: "Amazon privat", purpose: "privat" });
    const betrieb = await bank.createProviderAccount(actor, { name: "Amazon Shop", provider: "amazon", marketplace: marktplatz });
    await expect(bank.importStatement(actor, datei, null)).rejects.toThrow("Zu Amazon.de gibt es 2 Amazon-Konten. Wähle das richtige.");
    await expect(bank.importStatement(actor, datei, betrieb.id)).resolves.toMatchObject({ accountId: betrieb.id, added: 3 });
  });

  it("zählt in der Übersicht nur aktive Amazon-Konten", async () => {
    await ausgeschlossenesKonto();
    expect(await amazon.amazonSpSummary()).toMatchObject({ konten: 0 });
    await bank.createProviderAccount(actor, { name: "Amazon aktiv", provider: "amazon", marketplace: marktplatz });
    await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    expect(await amazon.amazonSpSummary()).toMatchObject({ konten: 1 });
  });
});
