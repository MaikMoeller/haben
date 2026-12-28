import { generateKeyPairSync } from "node:crypto";
import type { AppStoreClient, GooglePlayClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const p8 = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "haben@projekt.iam.gserviceaccount.com", private_key: rsa });
const ISSUER = "57246542-96fe-1a63-e053-0824d011072a";
const TODAY = new Date("2026-11-10T10:00:00Z");

describe.skipIf(!testDatabaseUrl)("Store-Abruf bei gleichzeitigem Verbindungswechsel (Postgres)", () => {
  let stores: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  let onAppleFetch: ((period: string) => Promise<Uint8Array | null>) | null = null;
  let onGoogleList: (() => Promise<{ name: string; month: string; size: number }[]>) | null = null;

  const appleClient: AppStoreClient = {
    financeDetail: (period) => (onAppleFetch ? onAppleFetch(period) : Promise.resolve(null)),
  };
  const googleClient: GooglePlayClient = {
    listEarnings: () => (onGoogleList ? onGoogleList() : Promise.resolve([])),
    download: async () => new Uint8Array([0x50, 0x4b, 3, 4]),
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    stores = await import("./index.ts");
    stores.setStoreClientFactories({ appstore: () => appleClient, googleplay: () => googleClient });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    onAppleFetch = null;
    onGoogleList = null;
    await leeren(sql)`truncate store_reports, store_connections, archive_files, bank_accounts cascade`;
  });

  it("überschreibt covered_to und last_sync_at nicht, wenn der App-Store-Zugang während des Abrufs gewechselt wird", async () => {
    const basis = { store: "appstore" as const, issuerId: ISSUER, keyId: "2X9R4HXF34", privateKey: p8 };
    await stores.saveStoreConnection(actor, { ...basis, vendorNumber: "85012345", fetchFrom: "2026-09" });

    let switched = false;
    onAppleFetch = async () => {
      if (!switched) {
        switched = true;
        // Während der HTTP-Abruf für den alten Account läuft, wechselt die Person auf einen anderen Account
        await stores.saveStoreConnection(actor, { ...basis, vendorNumber: "85099999", fetchFrom: "2026-10" });
      }
      return new Uint8Array([0x1f, 0x8b, 9]);
    };

    const result = await stores.syncStore(actor, "appstore", TODAY);
    expect(result.added).toEqual([]);
    expect(result.error).toBeNull();

    const [row] = await sql`
      select config->>'vendorNumber' as vendor, to_char(fetch_from, 'YYYY-MM-DD') as fetch_from,
             to_char(covered_to, 'YYYY-MM-DD') as covered_to, last_sync_at, last_error
      from store_connections where store = 'appstore'`;
    expect(row).toEqual({
      vendor: "85099999",
      fetch_from: "2026-10-01",
      covered_to: null,
      last_sync_at: null,
      last_error: null,
    });
    const [reports] = await sql`select count(*)::int as n from store_reports where store = 'appstore'`;
    expect(reports!.n).toBe(0);
  });

  it("schreibt weder last_error noch last_sync_at auf eine neue Verbindung, wenn ein laufender Abruf fehlschlägt", async () => {
    await stores.saveStoreConnection(actor, { store: "googleplay", bucket: "gs://pubsite_prod_rev_0001/", serviceAccountJson, fetchFrom: "2026-09" });

    let replaced = false;
    onGoogleList = async () => {
      if (!replaced) {
        replaced = true;
        await stores.saveStoreConnection(actor, { store: "googleplay", bucket: "gs://pubsite_prod_rev_0002/", serviceAccountJson, fetchFrom: "2026-10" });
        throw new Error("Alter Zugang gesperrt");
      }
      return [];
    };

    const summary = await stores.runDueStoreSyncs(TODAY);
    expect(summary.errors).toEqual(["Google Play: Abruf fehlgeschlagen: Alter Zugang gesperrt"]);

    const [row] = await sql`
      select config->>'bucket' as bucket, to_char(fetch_from, 'YYYY-MM-DD') as fetch_from, last_sync_at, last_error
      from store_connections where store = 'googleplay'`;
    expect(row).toEqual({
      bucket: "pubsite_prod_rev_0002",
      fetch_from: "2026-10-01",
      last_sync_at: null,
      last_error: null,
    });
  });

  it("speichert keine Berichte, wenn der Zugang während des Abrufs getrennt wird", async () => {
    await stores.saveStoreConnection(actor, {
      store: "appstore",
      issuerId: ISSUER,
      keyId: "2X9R4HXF34",
      vendorNumber: "85012345",
      privateKey: p8,
      fetchFrom: "2026-10",
    });

    onAppleFetch = async () => {
      await stores.deleteStoreConnection(actor, "appstore");
      return new Uint8Array([0x1f, 0x8b, 10]);
    };

    const result = await stores.syncStore(actor, "appstore", TODAY);
    expect(result.added).toEqual([]);
    expect(await sql`select store from store_connections where store = 'appstore'`).toEqual([]);
    const [reports] = await sql`select count(*)::int as n from store_reports where store = 'appstore'`;
    expect(reports!.n).toBe(0);
  });
});
