import { generateKeyPairSync } from "node:crypto";
import { PayPalClient } from "@haben/import";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, testDatabaseUrl } from "../../test-db.ts";
import { bankreferenzUmgebung, gutschrift, KENNUNGEN, type Umgebung, zahlung } from "../zahlungsdienstleister/test-bankreferenz.ts";

/*
 * Ausschließen und Zweck eines Kontos bei einem Zahlungsdienstleister, in das ein Abruf schreibt (#2864). PayPal nennt sein
 * Konto an der Verbindung, Etsy und die Stores nehmen immer das älteste betriebliche ihres Anbieters: Ein Ausschluss oder
 * anderer Zweck darf den Abruf nie still in ein anderes Konto lenken. Die Anbieter sind nachgebaut, alle Angaben erfunden.
 */

const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe.skipIf(!testDatabaseUrl)("Konto mit Abruf ausschließen oder privat stellen (Postgres, #2864)", () => {
  let u: Umgebung;
  let psp: typeof import("../zahlungsdienstleister/index.ts");

  beforeAll(async () => {
    u = await bankreferenzUmgebung();
    psp = await import("../zahlungsdienstleister/index.ts");
    const stores = await import("../stores/index.ts");
    const googleplay = () => ({ listEarnings: async () => [], download: async () => new Uint8Array() });
    stores.setStoreClientFactories({ googleplay, appstore: () => ({ financeDetail: async () => null }) });
  }, 60_000);

  afterAll(async () => {
    await u?.sql.end();
  });

  beforeEach(async () => {
    await leeren(u.sql)`truncate psp_connections, etsy_connections, store_connections, import_sources, bank_transactions, bank_imports, bank_accounts cascade`;
  });

  const zweck = (id: string, purpose: "privat" | "zahlungsdienstleister") => u.bank.updateAccount(u.actor, { id, name: "Konto", purpose });
  /** Das PayPal-Konto aus dem Abruf, neben dem Girokonto aus der Datei */
  const paypalKonto = async () => (await u.bank.listAccounts()).find((a) => a.provider === "paypal")!;
  const verbindung = async () => (await psp.verbindungenUebersicht()).verbindungen[0]!;

  it("PayPal: Der Abruf läuft in das Konto weiter, wenn es privat wird, und bucht dort nichts von selbst", async () => {
    await u.stand([zahlung(KENNUNGEN[0]!)], []);
    const { id } = await paypalKonto();
    await zweck(id, "privat");
    await u.abrufen([zahlung(KENNUNGEN[0]!), gutschrift(KENNUNGEN[0]!)]);
    const konten = (await u.bank.listAccounts()).filter((a) => a.provider);
    expect(konten.map((a) => [a.id, a.purpose, a.transactionTotal])).toEqual([[id, "privat", 2]]);
    expect(await u.zuordnungen()).toBe(0);
    // Die Einrichtung bietet das Privatkonto weiter zur Wahl an
    expect((await psp.verbindungenUebersicht()).konten.map((k) => k.id)).toEqual([id]);
  });

  it("PayPal: ausschließen geht erst nach dem Entfernen der Verbindung; danach nimmt keine neue das Konto", async () => {
    await u.stand([zahlung(KENNUNGEN[0]!)], []);
    const paypal = await paypalKonto();
    await expect(u.bank.excludeAccount(u.actor, paypal.id)).rejects.toThrow("In dieses Konto schreibt der Abruf von PayPal.");
    expect(await u.bank.excludeBlocker(paypal.id)).toMatch(/Entferne zuerst die Verbindung/);

    const { id, fetchFrom } = await verbindung();
    await psp.entferneVerbindung(u.actor, id);
    await u.bank.excludeAccount(u.actor, paypal.id);
    const neu = { provider: "paypal", name: "PayPal", eingabe: { clientId: "AaBbCcDdEeFf1234", clientSecret: "geheim-geheim-geheim" }, fetchFrom } as const;
    await expect(psp.speichereVerbindung(u.actor, neu)).rejects.toThrow(/ausgeschlossene Konto PayPal; nimm es zuerst wieder auf/);
    await expect(psp.speichereVerbindung(u.actor, { ...neu, bankAccountId: paypal.id })).rejects.toThrow(/ist ausgeschlossen; wähle ein anderes/);
    expect((await psp.verbindungenUebersicht()).konten).toEqual([]);
  });

  it("PayPal: Wird das gewählte Konto ausgeschlossen oder stillgelegt, während der Anbieter den Zugang prüft, entsteht keine Verbindung", async () => {
    const neu = { provider: "paypal", name: "PayPal", eingabe: { clientId: "AaBbCcDdEeFf1234", clientSecret: "geheim-geheim-geheim" } } as const;
    for (const [aendern, grund] of [
      [(id: string) => u.bank.excludeAccount(u.actor, id), /ausgeschlossen/],
      [(id: string) => u.bank.closeAccount(u.actor, { id, closedOn: "2026-10-31" }), /stillgelegt/],
    ] as const) {
      const { id } = await u.bank.createProviderAccount(u.actor, { name: "PayPal", provider: "paypal" });
      const antworten = (async (input: string | URL | Request) => {
        if (new URL(String(input)).pathname === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
        await aendern(id);
        return Response.json({ account_id: "BEISPIELHAENDLER1" });
      }) as typeof fetch;
      psp.setPayPalClientFactory((options) => new PayPalClient({ ...options, fetch: antworten, sleep: async () => {} }));
      await expect(psp.speichereVerbindung(u.actor, { ...neu, bankAccountId: id, fetchFrom: "2026-10-01" })).rejects.toThrow(grund);
      expect((await psp.verbindungenUebersicht()).verbindungen).toEqual([]);
    }
  });

  /** Je Anbieter ohne gewähltes Konto: verbinden und wieder trennen */
  const ohneKontowahl = [
    [
      "Etsy Payments",
      "etsy",
      async () => {
        const etsy = await import("../etsy/index.ts");
        await etsy.saveEtsyConnection(u.actor, { keystring: "abc", sharedSecret: "geheim", fetchFrom: "2026-06", sammelzeilen: true });
        const zugang = { sharedSecret: "geheim", accessToken: "gut", refreshToken: "erneuern", expiresAt: 4_000_000_000 };
        await etsy.storeEtsySecret(u.actor, zugang, { shopId: "12345678", shopName: "BeispielShop" });
        return () => etsy.disconnectEtsyConnection(u.actor);
      },
    ],
    [
      "Google Play",
      "googleplay",
      async () => {
        const stores = await import("../stores/index.ts");
        const serviceAccountJson = JSON.stringify({
          type: "service_account",
          client_email: "haben@projekt.iam.gserviceaccount.com",
          private_key: PRIVATE_KEY,
        });
        await stores.saveStoreConnection(u.actor, { store: "googleplay", bucket: "pubsite_prod_rev_1", serviceAccountJson, fetchFrom: "2026-08" });
        return () => stores.deleteStoreConnection(u.actor, "googleplay");
      },
    ],
  ] as const;

  it.each(ohneKontowahl)("%s: das Konto des Abrufs bleibt, bis die Verbindung entfernt ist; ein zweites geht frei", async (name, provider, verbinden) => {
    const erstes = await u.bank.createProviderAccount(u.actor, { name: "Erstes", provider });
    const zweites = await u.bank.createProviderAccount(u.actor, { name: "Versehen", provider });
    const trennen = await verbinden();

    await expect(u.bank.excludeAccount(u.actor, erstes.id)).rejects.toThrow(`In dieses Konto schreibt der Abruf von ${name}.`);
    // Ein Store-Konto wird auch ohne Verbindung kein Privatkonto
    const grund = provider === "etsy" ? `schreibt der Abruf von ${name}. Entferne zuerst die Verbindung` : "bleibt betrieblich";
    await expect(zweck(erstes.id, "privat")).rejects.toThrow(grund);
    await u.bank.excludeAccount(u.actor, zweites.id);

    // Umgekehrt: Ein älteres Konto nähme dem Abruf beim Wiederaufnehmen das Ziel weg
    await trennen();
    await u.bank.excludeAccount(u.actor, erstes.id);
    await u.bank.includeAccount(u.actor, zweites.id);
    await verbinden();
    await expect(u.bank.includeAccount(u.actor, erstes.id)).rejects.toThrow(`Der Abruf von ${name} schreibt schon in ein anderes Konto`);
  });
});
