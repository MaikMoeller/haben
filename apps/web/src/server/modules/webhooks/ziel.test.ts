import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

/*
 * Ziele der Webhooks (#3186): Link-Local (auch die Metadaten der Cloud) und unbestimmte Adressen sind gesperrt, auch als
 * IPv4-mapped IPv6 und hinter einem Namen. Gesendet wird an die geprüfte Adresse, nicht an eine zweite Auflösung.
 */
describe.skipIf(!testDatabaseUrl)("Webhooks: gesperrte Ziele (Postgres)", () => {
  let webhooks: typeof import("./index.ts");
  let senden: typeof import("./zustellen.ts").senden;
  let sql: postgres.Sql;
  let empfaenger: Empfaenger;
  const actor = "test-user";

  /** Namen, die der Test auflöst; alle anderen gibt es nicht */
  const namen = (eintraege: Record<string, string | string[]>) =>
    vi.mocked(lookup).mockImplementation((async (host: string) => {
      const adressen = eintraege[host];
      if (!adressen) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
      return [adressen].flat().map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    }) as unknown as typeof lookup);

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    webhooks = await import("./index.ts");
    webhooks.setAnstossenForTests(false);
    ({ senden } = await import("./zustellen.ts"));
    empfaenger = await empfaengerStarten();
  }, 30_000);

  afterAll(async () => {
    await empfaenger.close();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate webhook_deliveries, webhooks, mcp_tokens, company cascade`;
    await sql`insert into company (id, name, mcp_enabled) values (1, 'Testfirma', true)`;
    empfaenger.received.length = 0;
    namen({});
  });

  it("sendet nie an Link-Local oder unbestimmte Adressen, auch nicht als IPv4-mapped IPv6", async () => {
    const { port } = new URL(empfaenger.url);
    // 0.0.0.0 erreicht auf vielen Systemen den eigenen Rechner, hier den Empfänger
    for (const url of [
      `http://0.0.0.0:${port}/webhook`,
      "http://169.254.169.254/latest/meta-data",
      "http://[::ffff:169.254.169.254]/",
      "http://[::ffff:a9fe:a9fe]/",
      "http://[::]/",
      "http://[fe80::1]/",
    ]) {
      expect.soft(await senden(url, "geheim", crypto.randomUUID(), "{}"), url).toMatchObject({ ok: false, httpStatus: null, error: "Gesperrte Adresse" });
    }
    expect(empfaenger.received).toHaveLength(0);
  });

  it("prüft einen Namen nach der Auflösung und sendet an die geprüfte Adresse, nicht an eine neue Auflösung", async () => {
    const { port } = new URL(empfaenger.url);
    namen({ "metadaten.example": "169.254.169.254", "n8n.example": "127.0.0.1" });
    expect(await senden("http://metadaten.example/", "geheim", crypto.randomUUID(), "{}")).toMatchObject({ ok: false, error: "Gesperrte Adresse" });

    // n8n.example kennt nur dieser Test; löste fetch den Namen selbst noch einmal auf, käme nichts an
    expect(await senden(`http://n8n.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toEqual({ ok: true, httpStatus: 200 });
    expect(empfaenger.received[0]!.headers.host).toBe(`n8n.example:${port}`);
  });

  it("versucht nach einem Verbindungsfehler die nächste geprüfte Adresse, etwa localhost erst über ::1, der Empfänger nur auf IPv4", async () => {
    const { port } = new URL(empfaenger.url);
    namen({ "zwei.example": ["::1", "127.0.0.1"], "leer.example": [], "teils.example": ["127.0.0.1", "169.254.169.254"] });
    expect(await senden(`http://zwei.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toEqual({ ok: true, httpStatus: 200 });
    expect(empfaenger.received).toHaveLength(1);
    // Ohne Adresse nicht erreichbar; ist eine der Adressen gesperrt, geht nichts hinaus, auch nicht an die erlaubte
    expect(await senden(`http://leer.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toMatchObject({ ok: false, error: "Nicht erreichbar" });
    expect(await senden(`http://teils.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toMatchObject({ ok: false, error: "Gesperrte Adresse" });
    expect(empfaenger.received).toHaveLength(1);
  });

  it("hält die Frist für Auflösung und alle Adressen zusammen ein, damit die Übernahme der Zustellung nicht abläuft", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const frist = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(50));
    try {
      // Ein DNS-Server, der nie antwortet
      vi.mocked(lookup).mockImplementation((() => new Promise(() => {})) as unknown as typeof lookup);
      expect(await senden("http://haengt.example/webhook", "geheim", crypto.randomUUID(), "{}")).toMatchObject({ ok: false, error: "Zeitüberschreitung" });
    } finally {
      frist.mockRestore();
    }
  }, 2_000);

  it("teilt die eine Frist auf alle Adressen auf: die zweite bekommt keine neue", async () => {
    namen({ "zwei.example": ["::1", "127.0.0.1"] });
    const steuerung = new AbortController();
    const frist = vi.spyOn(AbortSignal, "timeout").mockReturnValue(steuerung.signal);
    const verweigert = Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED ::1:80") });
    const gesendet = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(verweigert)
      .mockImplementationOnce((_url, init) => {
        // Die zweite Adresse hängt, bis die gemeinsame Frist abläuft
        steuerung.abort(new DOMException("Frist", "TimeoutError"));
        return Promise.reject((init as RequestInit).signal!.reason);
      });
    try {
      expect(await senden("http://zwei.example/webhook", "geheim", crypto.randomUUID(), "{}")).toMatchObject({ ok: false, error: "Zeitüberschreitung" });
      expect(frist).toHaveBeenCalledTimes(1);
      expect(gesendet.mock.calls.map(([, init]) => (init as RequestInit).signal)).toEqual([steuerung.signal, steuerung.signal]);
    } finally {
      frist.mockRestore();
      gesendet.mockRestore();
    }
  });

  it("versucht nach einer Antwort keine weitere Adresse, auch nicht nach HTTP 500", async () => {
    namen({ "zwei.example": ["127.0.0.1", "127.0.0.1"] });
    const gesendet = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    try {
      expect(await senden("http://zwei.example/webhook", "geheim", crypto.randomUUID(), "{}")).toEqual({ ok: false, httpStatus: 500, error: "HTTP 500" });
      expect(gesendet).toHaveBeenCalledTimes(1);
    } finally {
      gesendet.mockRestore();
    }
  });

  it("prüft bei HTTPS das Zertifikat gegen den Namen, obwohl Haben an die geprüfte IP sendet", async () => {
    // Eigenes Zertifikat nur für n8n.example, wie in e2e/sso-tls.ts mit openssl erzeugt
    const verzeichnis = mkdtempSync(join(tmpdir(), "haben-webhooks-tls-"));
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(verzeichnis, "key.pem"), "-out", join(verzeichnis, "cert.pem")].concat([
        "-days",
        "1",
        "-subj",
        "/CN=n8n.example",
        "-addext",
        "subjectAltName=DNS:n8n.example",
      ]),
      { stdio: "ignore" },
    );
    const cert = readFileSync(join(verzeichnis, "cert.pem"));
    const server = createServer({ cert, key: readFileSync(join(verzeichnis, "key.pem")) }, (_request, response) => response.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    // Haben vertraut im Test dem eigenen Zertifikat, sonst ändert der Test nichts am Aufruf
    const echt = globalThis.fetch;
    const vertrauen = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((ziel, init) => echt(ziel, { ...init, tls: { ...(init as { tls?: object }).tls, ca: cert } } as RequestInit));
    try {
      namen({ "n8n.example": "127.0.0.1", "anders.example": "127.0.0.1" });
      expect(await senden(`https://n8n.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toEqual({ ok: true, httpStatus: 200 });
      // Dieselbe IP unter einem Namen, für den das Zertifikat nicht gilt
      expect(await senden(`https://anders.example:${port}/webhook`, "geheim", crypto.randomUUID(), "{}")).toMatchObject({
        ok: false,
        error: "Nicht erreichbar",
      });
    } finally {
      vertrauen.mockRestore();
      await new Promise((resolve) => server.close(resolve));
      rmSync(verzeichnis, { recursive: true });
    }
  });

  it("lehnt eine gesperrte Adresse schon beim Anlegen ab, auch hinter einem Namen", async () => {
    namen({ "metadaten.example": "169.254.169.254" });
    for (const url of ["http://169.254.169.254/latest", "http://[::ffff:169.254.169.254]/", "http://0.0.0.0/", "http://metadaten.example/"]) {
      await expect.soft(webhooks.createWebhook(actor, { url, events: ["rechnung.festgeschrieben"] }), url).rejects.toThrow("gesperrt");
    }
    expect(await sql`select 1 from webhooks`).toHaveLength(0);
    // Das eigene Netz und Loopback bleiben erlaubt, etwa n8n im selben Docker-Netz
    await webhooks.createWebhook(actor, { url: "http://10.0.0.5:5678/webhook", events: ["rechnung.festgeschrieben"] });
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
  });
});
