import { generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("eBay-Löschmeldungen (Postgres)", () => {
  let sql: postgres.Sql;
  let modul: typeof import("./ebay-loeschung.ts");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = async () => publicKey.export({ type: "spki", format: "pem" }).toString();
  const body = JSON.stringify({
    metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0" },
    notification: {
      notificationId: "test-nachricht",
      eventDate: "2026-12-04T10:00:00Z",
      data: { userId: "privat-user-id", username: "privater-name", eiasToken: "privater-eias" },
    },
  });
  const signature = Buffer.from(JSON.stringify({ kid: "key-1", signature: sign("sha1", Buffer.from(body), privateKey).toString("base64") })).toString("base64");
  const post = (text = body, header = signature) =>
    new Request("https://unvertrauter-host.example/api/eingang/ebay-kontoloeschung", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ebay-signature": header },
      body: text,
    });

  beforeAll(async () => {
    sql = await setupTestDb();
    Object.assign(process.env, {
      EBAY_DELETION_URL: "https://meldungen.example/api/eingang/ebay-kontoloeschung",
      EBAY_DELETION_TOKEN: "t".repeat(32),
      EBAY_DELETION_CONNECTION_ID: "00000000-0000-4000-8000-000000000001",
    });
    modul = await import("./ebay-loeschung.ts");
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:eBay-Einrichtung', true)`;
      await tx`insert into psp_connections (id, provider, name, account_id, ciphertext, fetch_from, abruf_start)
        values ('00000000-0000-4000-8000-000000000001', 'ebay', 'Mein eBay-Konto', 'muster', decode('00', 'hex'), '2026-01-01', '2026-01-01')`;
    });
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("bestätigt erst nach Dokumentation ohne Käuferkennungen; parallele Wiederholungen bleiben ein Ergebnis", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => modul.empfangeEbayLoeschung(post(), key)));
    expect(results.map((r) => r.status)).toEqual([204, 204, 204, 204]);
    expect(await sql`select count(*)::int as n from ebay_deletion_notifications`).toEqual([{ n: 1 }]);
    const stand = await modul.ebayLoeschmeldungen();
    expect(stand.anzahl).toBe(1);
    expect(stand.meldungen[0]!.ergebnis).toContain("Keine Käuferdaten importiert");
    const [row] = await sql`select * from ebay_deletion_notifications`;
    expect(JSON.stringify(row)).not.toContain("privat");
    expect(row!.result).toBe("keine_kaeuferdaten_finanzaufbewahrung");
    expect(Number.isFinite(Date.parse(stand.meldungen[0]!.processedAt))).toBe(true);
    const audit = await sql`select actor, new_value from audit_log where table_name = 'ebay_deletion_notifications'`;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toBe("system:ebay-kontoloeschung");
    expect(JSON.stringify(audit)).not.toMatch(/privat|ciphertext/);
  });
  it("speichert weder manipulierte noch unsignierte Meldungen", async () => {
    expect((await modul.empfangeEbayLoeschung(post(body, ""), key)).status).toBe(404);
    expect((await modul.empfangeEbayLoeschung(post(body.replace("privater-name", "fremd")), key)).status).toBe(412);
    expect((await modul.ebayLoeschmeldungen()).anzahl).toBe(1);
  });
  it("meldet Schlüsseldienstfehler als vorübergehenden Fehler und begrenzt den Body auch ohne Größenheader", async () => {
    expect(
      (
        await modul.empfangeEbayLoeschung(post(), async () => {
          throw new Error("privater-anbieterfehler");
        })
      ).status,
    ).toBe(503);
    expect((await modul.empfangeEbayLoeschung(post("x".repeat(32769)), key)).status).toBe(413);
  });
  it("weist ungültige Meldungen auch bei gesperrter Instanz mit 404 ab und verschiebt gültige Meldungen", async () => {
    const e = (await import("../../env.ts")).env();
    const vorher = e.HABEN_READONLY;
    const ladeSchluessel = vi.fn(key);
    e.HABEN_READONLY = true;
    try {
      expect((await modul.empfangeEbayLoeschung(post(body, ""), ladeSchluessel)).status).toBe(404);
      expect((await modul.empfangeEbayLoeschung(post(), ladeSchluessel)).status).toBe(503);
      expect(ladeSchluessel).not.toHaveBeenCalled();
    } finally {
      e.HABEN_READONLY = vorher;
    }
  });
  it("weist ungültige Anfragen nach Methode und Header mit 404 ab, bevor sie die Datenbank fragen", async () => {
    const { db } = await import("../../db/index.ts");
    const select = vi.spyOn(db, "select");
    try {
      const url = "https://meldungen.example/api/eingang/ebay-kontoloeschung";
      expect((await modul.empfangeEbayLoeschung(new Request(url, { method: "PUT" }), key)).status).toBe(404);
      expect((await modul.empfangeEbayLoeschung(post(body, ""), key)).status).toBe(404);
      expect((await modul.empfangeEbayLoeschung(post(body, "x".repeat(4097)), key)).status).toBe(404);
      const text = new Request(url, { method: "POST", headers: { "content-type": "text/plain", "x-ebay-signature": signature }, body });
      expect((await modul.empfangeEbayLoeschung(text, key)).status).toBe(404);
      expect((await modul.empfangeEbayLoeschung(new Request(url), key)).status).toBe(404);
      expect(select).not.toHaveBeenCalled();
    } finally {
      select.mockRestore();
    }
  });
  it("verwendet für die Challenge die konfigurierte URL und erlaubt kein Auslesen gespeicherter Meldungen", async () => {
    const response = await modul.empfangeEbayLoeschung(new Request("https://fremd.example/api/eingang/ebay-kontoloeschung?challenge_code=abc"), key);
    const { challengeAntwort } = await import("./ebay-loeschung-protokoll.ts");
    expect(await response.json()).toEqual({
      challengeResponse: challengeAntwort("abc", "t".repeat(32), "https://meldungen.example/api/eingang/ebay-kontoloeschung"),
    });
    expect((await modul.empfangeEbayLoeschung(new Request("https://fremd.example/api/eingang/ebay-kontoloeschung"), key)).status).toBe(404);
  });
  it("lässt sich nicht versehentlich per TRUNCATE leeren", async () => {
    await expect(sql`truncate ebay_deletion_notifications`).rejects.toThrow();
    await expect(sql`update ebay_deletion_notifications set result = 'anders'`).rejects.toThrow();
    await expect(sql`delete from ebay_deletion_notifications`).rejects.toThrow();
  });
  it("liefert bei Teilkonfiguration 404 und bei IP-Begrenzung eine leere 429-Antwort mit Retry-After", async () => {
    const e = (await import("../../env.ts")).env();
    const token = e.EBAY_DELETION_TOKEN;
    try {
      e.EBAY_DELETION_TOKEN = undefined;
      expect((await modul.empfangeEbayLoeschung(post(), key)).status).toBe(404);
      expect((await modul.ebayLoeschmeldungen()).eingerichtet).toBe(false);
    } finally {
      e.EBAY_DELETION_TOKEN = token;
    }
    const req = post();
    req.headers.set("x-forwarded-for", "203.0.113.8");
    const response = await modul.empfangeEbayLoeschung(req, async (_kid, ip) => {
      expect(ip).toBe("203.0.113.8");
      throw new Error("eBay-Schlüsselabruf je IP begrenzt.");
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.text()).toBe("");
  });
  it("verwendet die vertrauenswürdig ermittelte Client-IP und begrenzt IPv6 je /64 statt nach gefälschten Headern", async () => {
    for (const [adresse, forwarded, erwartet] of [
      ["203.0.113.8", "1.1.1.1", "203.0.113.8"],
      ["172.18.0.3", "1.1.1.1, 198.51.100.9", "198.51.100.9"],
      ["2001:db8:1:2::1234", "1.1.1.1", "2001:db8:1:2::/64"],
      ["2001:db8:1:2::5678", "2.2.2.2", "2001:db8:1:2::/64"],
      ["", "1.1.1.1", "unbekannt"],
    ]) {
      const request = Object.assign(post(), { runtime: { node: { req: { socket: { remoteAddress: adresse } } } } });
      request.headers.set("x-forwarded-for", forwarded!);
      request.headers.set("x-real-ip", "9.9.9.9");
      let erkannt: string | undefined;
      const response = await modul.empfangeEbayLoeschung(request, async (_kid, ip) => {
        erkannt = ip;
        throw new Error("eBay-Schlüsselabruf je IP begrenzt.");
      });
      expect(response.status).toBe(429);
      expect(erkannt).toBe(erwartet);
    }
  });
  it("erlaubt den expliziten Erstaufbau ohne fertige OAuth-Verbindung ausschließlich für die Challenge", async () => {
    const e = (await import("../../env.ts")).env();
    const setup = e as typeof e & { EBAY_DELETION_SETUP?: boolean };
    const id = e.EBAY_DELETION_CONNECTION_ID;
    const bisher = setup.EBAY_DELETION_SETUP;
    const challenge = () => new Request("https://meldungen.example/api/eingang/ebay-kontoloeschung?challenge_code=start");
    try {
      setup.EBAY_DELETION_SETUP = true;
      expect((await modul.empfangeEbayLoeschung(post(), key)).status).toBe(404);
      expect((await modul.ebayLoeschmeldungen()).eingerichtet).toBe(false);
      e.EBAY_DELETION_CONNECTION_ID = undefined;
      setup.EBAY_DELETION_SETUP = false;
      expect((await modul.empfangeEbayLoeschung(challenge(), key)).status).toBe(200);
      setup.EBAY_DELETION_SETUP = true;
      expect((await modul.empfangeEbayLoeschung(challenge(), key)).status).toBe(200);
      expect((await modul.empfangeEbayLoeschung(post(), key)).status).toBe(404);
      expect((await modul.ebayLoeschmeldungen()).eingerichtet).toBe(false);
      expect((await modul.ebayLoeschmeldungen()).anzahl).toBe(1);
    } finally {
      e.EBAY_DELETION_CONNECTION_ID = id;
      setup.EBAY_DELETION_SETUP = bisher;
    }
  });
  it("verwendet eine vorhandene eBay-Verbindung ohne interne UUID in der Serverkonfiguration", async () => {
    const e = (await import("../../env.ts")).env();
    const id = e.EBAY_DELETION_CONNECTION_ID;
    try {
      e.EBAY_DELETION_CONNECTION_ID = undefined;
      expect((await modul.ebayLoeschmeldungen()).eingerichtet).toBe(true);
      expect((await modul.empfangeEbayLoeschung(post(), key)).status).toBe(204);
    } finally {
      e.EBAY_DELETION_CONNECTION_ID = id;
    }
  });
});
