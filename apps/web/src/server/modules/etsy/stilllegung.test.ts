import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EtsyClient } from "@haben/import";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* „Jetzt abrufen“ bei Etsy, wenn das Etsy-Konto stillgelegt ist (#2899) */

let abrufe = 0;
const client: EtsyClient = {
  async ledger() {
    abrufe++;
    return [
      {
        entry_id: 1,
        amount: -500,
        currency: "EUR",
        ledger_type: "PAYMENT_GROSS",
        reference_type: "shop_payment",
        reference_id: "5000000001",
        created_timestamp: Math.floor(new Date("2023-06-20T10:00:00Z").getTime() / 1000),
      },
    ];
  },
  async ordersFor() {
    return new Map([["5000000001", "1000000001"]]);
  },
  async shop() {
    return { shopId: "35160089", shopName: "NiruHobbyArt" };
  },
  tokens: () => ({ accessToken: "gut", refreshToken: "erneuern", expiresAt: 4_000_000_000 }),
};

describe.skipIf(!testDatabaseUrl)("Etsy-Abruf von Hand bei stillgelegtem Konto (Postgres)", () => {
  let etsy: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    etsy = await import("./index.ts");
    bank = await import("../bank/index.ts");
    etsy.setEtsyClientFactory(() => client);
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("fragt Etsy nicht ab, nennt den Grund und setzt keinen Fehler am Zugang; wieder aufgenommen läuft der Abruf", async () => {
    await etsy.saveEtsyConnection(actor, { keystring: "abc", sharedSecret: "geheim", fetchFrom: "2023-06", sammelzeilen: true });
    await etsy.storeEtsySecret(
      actor,
      { sharedSecret: "geheim", accessToken: "gut", refreshToken: "erneuern", expiresAt: 4_000_000_000 },
      { shopId: "35160089", shopName: "NiruHobbyArt" },
    );
    const { id } = await bank.createProviderAccount(actor, { name: "Etsy Payments", provider: "etsy" });
    await bank.closeAccount(actor, { id, closedOn: "2023-05-31" });

    const jetzt = new Date("2023-07-05T10:00:00Z");
    const ergebnis = await etsy.syncEtsy(actor, jetzt);
    expect(ergebnis).toMatchObject({ entries: 0, added: 0, accountName: "Etsy Payments", error: null });
    expect(ergebnis.messages.join(" ")).toMatch(/seit dem 31\.05\.2023 stillgelegt/);
    expect(abrufe).toBe(0);
    const [zugang] = await sql`select last_error, last_sync_at from etsy_connections`;
    expect(zugang).toMatchObject({ last_error: null, last_sync_at: null });

    await bank.reopenAccount(actor, id);
    expect(await etsy.syncEtsy(actor, jetzt)).toMatchObject({ entries: 1, error: null });
    expect(abrufe).toBe(1);
  });
});
