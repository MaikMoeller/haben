import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeElsterClient, TEST_HERSTELLER_ID, type ElsterClient, type ElsterResult } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Dateien unter server/ ohne Tests, rekursiv */
function serverSources(dir = fileURLToPath(new URL("../../", import.meta.url))): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return serverSources(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !["test-db.ts", "test-eric.ts"].includes(e.name) ? [path] : [];
  });
}

/** Echter Client ohne isFake, der mitschreibt und auf Wunsch wartet */
function liveClient(log: string[] = [], options: { delay?: number; answer?: Partial<ElsterResult> } = {}): ElsterClient {
  const fake = new FakeElsterClient();
  return {
    validate: (xml) => fake.validate(xml),
    send: async (xml, certificate, pin, sendOptions) => {
      log.push(`send ${pin}`);
      if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
      return { ...(await fake.send(xml, certificate, pin, sendOptions)), ...options.answer };
    },
    fetchPostfach: (...args) => fake.fetchPostfach(...args),
  };
}

describe("ELSTER-Gateway: Struktur", () => {
  it("nur das Gateway kennt Test-Hersteller-ID, simulierten Client, Zertifikat, PIN und Sendesperre", () => {
    const forbidden =
      /TEST_HERSTELLER_ID|\.isFake\b|"isFake" in|certificate\.ciphertext|decrypt\(certificate\.pinCiphertext\)|pg_advisory_xact_lock\(hashtext\(\$\{key\}\)\)/;
    const sources = serverSources();
    // Die Suche sieht alle Module, nicht nur diesen Ordner
    expect(sources.some((file) => file.endsWith(join("finanzamt", "postfach.ts")))).toBe(true);
    const offenders = sources
      .filter((file) => !file.endsWith(join("elster", "elster-gateway.ts")))
      .filter((file) => forbidden.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
    // Und kein Dienst importiert ELSTER-Infrastruktur mehr aus der Voranmeldung
    const fromVat = serverSources().filter((file) =>
      /import \{[^}]*\b(loadActiveCertificate|PRODUKT_VERSION|underSendLock|protocolSubmission)\b[^}]*\} from "[^"]*vat\.ts"/.test(readFileSync(file, "utf8")),
    );
    expect(fromVat).toEqual([]);
  });
});

describe("ELSTER-Gateway: Struktur, echtes Senden", () => {
  it("nur das Gateway sendet Abgaben, damit eine unklare immer sperrt (#3825); die Bestätigung im Postfach ist keine", () => {
    const sendend = serverSources().filter((file) => /(?<!\bchild|\bsuper)\.send\(/.test(readFileSync(file, "utf8")));
    expect(sendend.map((file) => file.split(sep).slice(-2).join("/")).sort()).toEqual(["elster/elster-gateway.ts", "finanzamt/postfach.ts"]);
  });
});

describe.skipIf(!testDatabaseUrl)("ELSTER-Gateway (Postgres)", () => {
  let sql: postgres.Sql;
  let gateway: typeof import("./elster-gateway.ts");
  let crypto: typeof import("../../crypto.ts");
  let finanzamt: typeof import("../finanzamt/finanzamt.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    gateway = await import("./elster-gateway.ts");
    crypto = await import("../../crypto.ts");
    finanzamt = await import("../finanzamt/finanzamt.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_certificates, elster_messages, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')`;
  });

  it("mit ERiC ohne eigene Hersteller-ID lehnt das Gateway jeden Vorgang ab, mit dem Satz der Oberfläche", () => {
    // ERiC-Entwicklerhandbuch 44.3.6.0, Kap. 6.5.3 und 10.1.1: die Test-Hersteller-ID ist gesperrt, auch für Testfälle
    const client = liveClient();
    const senden = "Zum Senden fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).";
    const abrufen = "Zum Abrufen fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).";
    for (const vorgang of ["validate", "test", "send"] as const) {
      expect(() => gateway.zugang(client, vorgang, undefined)).toThrow(senden);
      expect(() => gateway.zugang(client, vorgang, "")).toThrow(senden);
      expect(() => gateway.zugang(client, vorgang, undefined, gateway.SENDEN)).toThrow(senden);
      expect(() => gateway.zugang(client, vorgang, undefined, gateway.ABRUF)).toThrow(abrufen);
    }
    // „Formate mit ERiC prüfen“ sendet nichts; die Meldung spricht vom Prüfen
    expect(() => gateway.zugang(client, "validate", undefined, gateway.PRUEFEN)).toThrow("Zum Prüfen fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
    expect(() => gateway.zugang(client, "test", undefined)).toThrow(gateway.ElsterGatewayError);
  });

  it("mit ERiC und eigener Hersteller-ID gehen alle Vorgänge mit ihr", () => {
    const client = liveClient();
    expect(gateway.zugang(client, "validate", "12345")).toEqual({ test: true, herstellerId: "12345" });
    expect(gateway.zugang(client, "test", "12345", gateway.ABRUF)).toEqual({ test: true, herstellerId: "12345" });
    expect(gateway.zugang(client, "send", "12345")).toEqual({ test: false, herstellerId: "12345" });
  });

  it("mit dem simulierten Client geht nichts echt, Prüfen und Test schon, ohne eigene ID mit der Test-ID", () => {
    const fake = new FakeElsterClient();
    expect(gateway.isSimulated(fake)).toBe(true);
    expect(gateway.isSimulated(liveClient())).toBe(false);
    expect(gateway.zugang(fake, "validate", undefined)).toEqual({ test: true, herstellerId: TEST_HERSTELLER_ID });
    expect(gateway.zugang(fake, "test", "", gateway.ABRUF)).toEqual({ test: true, herstellerId: TEST_HERSTELLER_ID });
    expect(gateway.zugang(fake, "test", "12345")).toEqual({ test: true, herstellerId: "12345" });
    for (const id of ["12345", undefined]) {
      expect(() => gateway.zugang(fake, "send", id)).toThrow(/Ohne ERiC ist keine Echtübermittlung möglich/);
      expect(() => gateway.zugang(fake, "send", id, gateway.ABRUF)).toThrow(/Ohne ERiC ist kein echter Abruf möglich/);
      expect(() => gateway.zugang(fake, "send", id, gateway.SENDEN)).toThrow(/Ohne ERiC ist kein echtes Senden möglich/);
    }
  });

  it("ohne eigene Hersteller-ID ruft eine Übermittlung ERiC nicht auf und protokolliert nichts", async () => {
    await certificate("1234");
    const log: string[] = [];
    const client: ElsterClient = {
      ...liveClient(log),
      validate: async (xml) => {
        log.push("validate");
        return new FakeElsterClient().validate(xml);
      },
    };
    const schritte: string[] = [];
    for (const vorgang of ["validate", "test", "send"] as const) {
      await expect(
        gateway.uebermitteln(client, {
          actor,
          sperre: "haben.test.ohne-id",
          vorgang,
          herstellerId: undefined,
          pin: "1234",
          vorbereiten: async () => {
            schritte.push(`vorbereiten ${vorgang}`);
            return { xml: "<xml/>", daten: null };
          },
          abgabe: {
            art: "ustva",
            titel: () => "Test",
            protokollieren: async () => {
              schritte.push(`protokollieren ${vorgang}`);
              return null;
            },
          },
        }),
      ).rejects.toThrow("Zum Senden fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
    }
    expect(log).toEqual([]);
    expect(schritte).toEqual([]);
  });

  // Dass die Abgabe dann gesperrt ist und sich nachtragen lässt: ohne-antwort.test.ts
  it("scheitert das Protokoll nach der Echtübermittlung, bleibt der Nachweis im Log", async () => {
    const stand = { art: "ustva" as const, xml: "<xml/>", daten: null };
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const ok = { ok: true, code: 0, message: "ok", transferTicket: "tt-1", responseXml: "", serverResponseXml: "" };
      await expect(
        gateway.protocolSubmission("send", ok, stand, async () => {
          throw new Error("DB weg");
        }),
      ).rejects.toThrow(/angenommen \(Transferticket tt-1\).*nicht erneut senden/);
      // Bei Test oder Fehlschlag kein Sonderweg: der ursprüngliche Fehler
      await expect(gateway.protocolSubmission("test", ok, stand, async () => Promise.reject(new Error("DB weg")))).rejects.toThrow("DB weg");
      await expect(gateway.protocolSubmission("send", { ...ok, ok: false }, stand, async () => Promise.reject(new Error("DB weg")))).rejects.toThrow("DB weg");
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(1);
    // Transferticket und XML als Felder, der Fehler darin (log.ts)
    expect(errors[0]?.[1]).toMatchObject({ transferTicket: "tt-1", requestXml: "<xml/>", error: expect.any(Error) });
  });
  it("zählt die Antworten von ERiC für /api/metrics nach Vorgang und Ergebnis, eine fehlende PIN nicht", async () => {
    const metriken = await import("../../metriken.ts");
    metriken.resetMetrics();
    const zaehler = () => metriken.metricsText({ version: null, commit: null, up: true }).match(/^haben_elster_submissions_total\{.*$/gm);
    const u = (vorgang: "validate" | "test") => ({
      actor,
      sperre: "haben.test.metriken",
      vorgang,
      herstellerId: "12345",
      vorbereiten: async () => ({ xml: "<xml/>", daten: null }),
      abgabe: { art: "ustva" as const, titel: () => "Test", protokollieren: async () => null },
    });
    const geprueft: ElsterResult = { ok: true, code: 0, message: "ok", responseXml: "", serverResponseXml: "" };
    await gateway.uebermitteln({ ...liveClient(), validate: async () => geprueft }, u("validate"));
    const abgelehnt = liveClient([], { answer: { ok: false, message: "Plausibilitätsfehler" } });
    await certificate("1234");
    await gateway.uebermitteln(abgelehnt, { ...u("test"), pin: "1234" });
    const absturz = { ...liveClient(), send: async () => Promise.reject(new Error("Worker beendet")) };
    await expect(gateway.uebermitteln(absturz, { ...u("test"), pin: "1234" })).rejects.toThrow("Worker beendet");
    // Ohne PIN fragt Haben ERiC gar nicht
    await expect(gateway.uebermitteln(liveClient(), u("test"))).rejects.toThrow("Die Zertifikats-PIN fehlt.");
    // Ohne eigene Hersteller-ID ebenso nicht
    await expect(gateway.uebermitteln(liveClient(), { ...u("test"), pin: "1234", herstellerId: undefined })).rejects.toThrow(/fehlt die eigene Hersteller-ID/);
    expect(zaehler()).toEqual([
      'haben_elster_submissions_total{kind="validate",result="ok"} 1',
      'haben_elster_submissions_total{kind="validate",result="error"} 0',
      'haben_elster_submissions_total{kind="test",result="ok"} 0',
      'haben_elster_submissions_total{kind="test",result="error"} 2',
      'haben_elster_submissions_total{kind="send",result="ok"} 0',
      'haben_elster_submissions_total{kind="send",result="error"} 0',
    ]);
  });

  const certificate = (pin?: string) =>
    sql`insert into elster_certificates (filename, ciphertext, pin_ciphertext)
      values ('test.pfx', ${crypto.encrypt(new Uint8Array([7, 7]))}, ${pin ? crypto.encrypt(new TextEncoder().encode(pin)) : null})`;

  it("Signatur: Zertifikat und PIN, die gespeicherte nur wo erlaubt", async () => {
    await expect(gateway.signatur({ pin: "1234" })).rejects.toThrow("Es ist kein ELSTER-Zertifikat hinterlegt.");
    await certificate("9999");
    const signed = await gateway.signatur({ pin: "1234" });
    expect([...signed.pfx]).toEqual([7, 7]);
    expect(signed.pin).toBe("1234");
    // Ohne PIN: nur mit gespeicherter, und nur wenn der Vorgang das erlaubt
    await expect(gateway.signatur({})).rejects.toThrow("Die Zertifikats-PIN fehlt.");
    expect((await gateway.signatur({ gespeichertePin: true })).pin).toBe("9999");
    await sql`update elster_certificates set pin_ciphertext = null`;
    await expect(gateway.signatur({ gespeichertePin: true })).rejects.toThrow("Die Zertifikats-PIN fehlt.");
  });

  it("Sendesperre: zwei Echtübermittlungen desselben Vorgangs laufen nacheinander, Tests nicht", async () => {
    const order: string[] = [];
    const work = (name: string) => async () => {
      order.push(`${name} start`);
      await new Promise((resolve) => setTimeout(resolve, 100));
      order.push(`${name} ende`);
    };
    await Promise.all([gateway.underSendLock("haben.test.a", "send", work("1")), gateway.underSendLock("haben.test.a", "send", work("2"))]);
    expect(order).toEqual(order[0] === "1 start" ? ["1 start", "1 ende", "2 start", "2 ende"] : ["2 start", "2 ende", "1 start", "1 ende"]);
    order.length = 0;
    // Andere Vorgänge und Testübermittlungen warten nicht
    await Promise.all([gateway.underSendLock("haben.test.a", "send", work("1")), gateway.underSendLock("haben.test.b", "send", work("2"))]);
    expect(order.slice(0, 2).sort()).toEqual(["1 start", "2 start"]);
    order.length = 0;
    await Promise.all([gateway.underSendLock("haben.test.a", "test", work("1")), gateway.underSendLock("haben.test.a", "test", work("2"))]);
    expect(order.slice(0, 2).sort()).toEqual(["1 start", "2 start"]);
  });

  it("Nachrichten an das Finanzamt: ein Doppelklick sendet nacheinander, nicht gleichzeitig, und alles ist protokolliert", async () => {
    await certificate();
    const log: string[] = [];
    const client = liveClient(log, { delay: 100 });
    const antrag = {
      topic: "vorauszahlung" as const,
      quartal: "Q4" as const,
      jahr: new Date().getFullYear(),
      text: "Bitte herabsetzen.",
      figures: { wanted: 1 },
    };
    const started = Date.now();
    await Promise.all([
      finanzamt.sendMessage(actor, antrag, client, { kind: "send", pin: "1", herstellerId: "12345" }),
      finanzamt.sendMessage(actor, antrag, client, { kind: "send", pin: "1", herstellerId: "12345" }),
    ]);
    // Zweimal 100 ms nacheinander, nicht parallel
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    const rows = await sql`select kind, ok from elster_messages`;
    expect(rows).toHaveLength(2);
    expect(log).toEqual(["send 1", "send 1"]);
  });
});
