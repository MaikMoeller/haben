import type { EtsyClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Einen Etsy-Shop neu verbinden, dessen Konto nicht mehr bereitsteht (#2864). Der Shop bleibt an das Konto gebunden, in das
 * sein Abruf zuerst schrieb (import_sources): Mit einem anderen Konto lehnte jeder Abruf ab. Shops und Beträge sind erfunden.
 */

const SHOP = { shopId: "12345678", shopName: "BeispielShop" };
const ZWEITER_SHOP = { shopId: "87654321", shopName: "ZweitShop" };
const JETZT = new Date("2026-07-05T10:00:00Z");

let shop = SHOP;
let tausch = 0;
const client: EtsyClient = {
  ledger: async () => [
    {
      entry_id: Number(shop.shopId),
      amount: 500,
      currency: "EUR",
      ledger_type: "PAYMENT_GROSS",
      reference_type: "shop_payment",
      reference_id: "5000000001",
      created_timestamp: Math.floor(new Date("2026-06-20T10:00:00Z").getTime() / 1000),
    },
  ],
  ordersFor: async () => new Map([["5000000001", "1000000001"]]),
  shop: async () => shop,
  tokens: () => ({ accessToken: "gut", refreshToken: "erneuern", expiresAt: 4_000_000_000 }),
};

describe.skipIf(!testDatabaseUrl)("Etsy-Shop neu verbinden (Postgres)", () => {
  let etsy: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    etsy = await import("./index.ts");
    bank = await import("../bank/index.ts");
    etsy.setEtsyClientFactory(() => client);
    // Der Tausch des Codes gegen Token geht ohne nachgebauten Client über fetch an Etsy; jede Freigabe bringt neue Token
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ access_token: `zugang-${++tausch}`, refresh_token: `erneuern-${tausch}`, expires_in: 3600 }),
    );
  }, 60_000);

  beforeEach(async () => {
    shop = SHOP;
    await leeren(sql)`truncate etsy_connections, import_sources, bank_transactions, bank_imports, bank_accounts cascade`;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await sql?.end();
  });

  async function verbinden() {
    await etsy.saveEtsyConnection(actor, { keystring: "abc", sharedSecret: "geheim", fetchFrom: "2026-06" });
    const state = new URL(await etsy.startEtsyConnection(actor)).searchParams.get("state") ?? "";
    return etsy.completeEtsyConnection(actor, { state, code: "code" });
  }

  const konten = async () => (await sql<{ name: string }[]>`select name from bank_accounts order by created_at`).map((k) => k.name);
  const etsyKonto = async () => (await bank.listAccounts()).find((k) => k.provider === "etsy")!;

  /** Verbunden, einmal abgerufen und wieder getrennt: Der Shop gehört jetzt zu seinem Konto */
  async function abgerufenUndGetrennt() {
    expect(await verbinden()).toMatchObject({ ok: true });
    expect(await etsy.syncEtsy(actor, JETZT)).toMatchObject({ added: 1, error: null });
    await etsy.disconnectEtsyConnection(actor);
    return (await etsyKonto()).id;
  }

  /** Abgelehnt: der Grund steht an der Karte, verbunden ist nichts und ein weiteres Konto gibt es auch nicht */
  async function erwarteAbgelehnt(grund: string, vorhanden: string[]) {
    expect(await verbinden()).toEqual({ ok: false, message: grund });
    expect(await etsy.etsySummary()).toMatchObject({ connected: false, shopId: "", lastError: grund });
    expect(await konten()).toEqual(vorhanden);
  }

  async function erwarteAbrufLaeuft(id: string) {
    expect(await verbinden()).toMatchObject({ ok: true });
    expect(await etsy.syncEtsy(actor, JETZT)).toMatchObject({ accountId: id, error: null });
  }

  it("legt neben dem ausgeschlossenen Konto kein neues an; wieder aufgenommen läuft der Abruf", async () => {
    const id = await abgerufenUndGetrennt();
    await bank.excludeAccount(actor, id);
    await erwarteAbgelehnt("Dieser Etsy-Shop schreibt in das ausgeschlossene Konto Etsy; nimm es zuerst wieder auf.", ["Etsy"]);
    await bank.includeAccount(actor, id);
    await erwarteAbrufLaeuft(id);
  });

  it("legt neben dem privaten Konto kein neues an; wieder betrieblich läuft der Abruf", async () => {
    const id = await abgerufenUndGetrennt();
    await bank.updateAccount(actor, { id, name: "Etsy", purpose: "privat" });
    await erwarteAbgelehnt("Dieser Etsy-Shop schreibt in das private Konto Etsy; stell seinen Zweck zuerst auf „Zahlungsdienstleister“.", ["Etsy"]);
    await bank.updateAccount(actor, { id, name: "Etsy", purpose: "zahlungsdienstleister" });
    await erwarteAbrufLaeuft(id);
  });

  it("wechselt nicht zu einem älteren Konto, das inzwischen wieder aufgenommen ist", async () => {
    const alt = await bank.createProviderAccount(actor, { name: "Etsy alt", provider: "etsy" });
    await bank.excludeAccount(actor, alt.id);
    const id = await abgerufenUndGetrennt();
    await bank.includeAccount(actor, alt.id);
    await erwarteAbgelehnt("Dieser Etsy-Shop schreibt in das Konto Etsy, der Abruf nähme aber das ältere Konto Etsy alt. Schließ zuerst Etsy alt aus.", [
      "Etsy alt",
      "Etsy",
    ]);
    await bank.excludeAccount(actor, alt.id);
    await erwarteAbrufLaeuft(id);
  });

  it("lässt beim Ablehnen die bestehende Verbindung zu einem anderen Shop, wie sie ist", async () => {
    await bank.excludeAccount(actor, await abgerufenUndGetrennt());
    shop = ZWEITER_SHOP;
    expect(await verbinden()).toMatchObject({ ok: true });
    const vorher = await etsy.loadEtsyConnection();
    shop = SHOP;
    expect(await verbinden()).toMatchObject({ ok: false, message: expect.stringContaining("ausgeschlossene Konto Etsy") });
    const nachher = await etsy.loadEtsyConnection();
    expect(nachher!.row.shopId).toBe(ZWEITER_SHOP.shopId);
    expect(nachher!.secret).toEqual(vorher!.secret);
  });
});
