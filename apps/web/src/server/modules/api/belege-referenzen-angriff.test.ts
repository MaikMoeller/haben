import type postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Angriffstests zu den Filtern nach Bestell- und Lieferscheinnummer (#3498): Der Wert steht nur als Parameter in SQL, ohne
 * Recht lässt sich keine Nummer erraten, und kaputte Werte enden nie mit 500. Werte aus der Datei prüft
 * belege-referenzen.test.ts.
 */

const FELDER = ["buyerOrderReference", "despatchAdviceReference"] as const;

let sql: postgres.Sql;
let api: typeof import("./index.ts");
let mcp: typeof import("../mcp/index.ts");
let tokens: typeof import("../mcp/tokens.ts");
let mcpServer: typeof import("../mcp/server.ts");
let dbm: typeof import("../../db/index.ts");
let token = "";
let belegId = "";
const actor = "test-user";

const tokenMit = (scopes: import("../mcp/index.ts").TokenScope[]) => mcp.createMcpToken({ name: "Angriff", days: 30, scopes }, new Date(), actor);

beforeAll(async () => {
  if (!testDatabaseUrl) return;
  sql = await setupTestDb();
  await leeren(sql)`truncate mcp_calls, mcp_tokens, documents, company cascade`;
  await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
  await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', 'SKR03')`;
  const gelesen = { buyerOrderReference: "GEHEIM-13", despatchAdviceReference: "GEHEIM-16" };
  const [beleg] = await sql<{ id: string }[]>`
    insert into documents (sha256, filename, mime_type, size, extracted_by, extraction_status, extraction)
    values ('angriff', 'r.xml', 'application/xml', 1, 'xrechnung', 'fertig', ${JSON.stringify(gelesen)}::text::jsonb) returning id`;
  belegId = beleg!.id;
  api = await import("./index.ts");
  mcp = await import("../mcp/index.ts");
  tokens = await import("../mcp/tokens.ts");
  mcpServer = await import("../mcp/server.ts");
  dbm = await import("../../db/index.ts");
  await mcp.setMcpEnabled(actor, true);
  ({ token } = await tokenMit(["belege:lesen"]));
}, 60_000);

afterAll(async () => {
  await sql?.end();
});

async function lesen(pfad: string, mit = token) {
  mcpServer.resetRateLimitForTests();
  const antwort = await api.handleApiRequest(new Request(`http://localhost:3000/api/v1${pfad}`, { headers: { Authorization: `Bearer ${mit}` } }));
  const text = await antwort.text();
  return { status: antwort.status, text, json: JSON.parse(text) as { total: number } };
}

type Unsafe = (text: string, params?: unknown[], optionen?: unknown) => unknown;

/** Schreibt mit, was Drizzle an Postgres schickt; `referenz` sind die Abfragen, die eines der beiden Felder lesen */
function mitschnitt() {
  const client = (dbm.db as unknown as { $client: { unsafe: Unsafe } }).$client;
  const abfragen: { text: string; params: unknown[] }[] = [];
  const original = client.unsafe.bind(client);
  const spion = vi.spyOn(client, "unsafe").mockImplementation((text, params, optionen) => {
    abfragen.push({ text, params: params ?? [] });
    return original(text, params, optionen);
  });
  return { abfragen, referenz: () => abfragen.filter((a) => FELDER.some((feld) => a.text.includes(feld))), ende: () => spion.mockRestore() };
}

it.skipIf(!testDatabaseUrl)("Liste und Zählung binden den Filterwert als Parameter, auch zusammen mit den übrigen Filtern", async () => {
  const spur = mitschnitt();
  try {
    const marke = "MARKE'--\\%";
    const alle = { buyerOrderReference: marke, despatchAdviceReference: marke, externalSource: marke, externalId: marke, status: "neu", limit: "5" };
    expect(await lesen(`/belege?${new URLSearchParams(alle)}`)).toMatchObject({ status: 200, json: { total: 0 } });
    const referenz = spur.referenz();
    expect(referenz).toHaveLength(2);
    expect(referenz.filter((a) => a.text.startsWith("select count(*)"))).toHaveLength(1);
    for (const abfrage of spur.abfragen) expect(abfrage.text).not.toContain("MARKE");
    for (const abfrage of referenz) expect(abfrage.params.filter((p) => p === marke)).toHaveLength(4);
  } finally {
    spur.ende();
  }
});

it.skipIf(!testDatabaseUrl)(
  "jedes Recht einzeln: Nur belege:* filtert und liest; sonst 403, mit Treffer und ohne gleich, und keine Abfrage auf die Nummern",
  async () => {
    const darf: string[] = [];
    const spur = mitschnitt();
    try {
      for (const scope of tokens.TOKEN_SCOPES) {
        // In der Datenbank gesetzt: Rechte zum Festschreiben und Mahnen gibt es sonst nur mit einer Quelle
        const neu = await tokenMit(["haben:lesen"]);
        await sql`update mcp_tokens set scopes = ${[scope]}::text[] where id = ${neu.id}`;
        spur.abfragen.length = 0;
        const treffer = await lesen("/belege?buyerOrderReference=GEHEIM-13", neu.token);
        const daneben = await lesen("/belege?buyerOrderReference=GIBT-ES-NICHT", neu.token);
        const einzeln = await lesen(`/belege/${belegId}`, neu.token);
        if (treffer.status === 200) {
          darf.push(scope);
          expect([treffer.json.total, daneben.json.total, einzeln.status], scope).toEqual([1, 0, 200]);
          continue;
        }
        expect([treffer.status, daneben.status, einzeln.status], scope).toEqual([403, 403, 403]);
        expect(daneben.text, scope).toBe(treffer.text);
        expect(treffer.text + einzeln.text, scope).not.toContain("GEHEIM");
        expect(spur.referenz(), scope).toEqual([]);
      }
    } finally {
      spur.ende();
    }
    expect(darf.sort()).toEqual(["belege:anlegen", "belege:bearbeiten", "belege:buchen", "belege:dateien", "belege:lesen"]);
  },
  60_000,
);

it.skipIf(!testDatabaseUrl)(
  "kaputte und übergroße Filterwerte: 400 oder kein Treffer, nie 500 und keine Interna",
  async () => {
    const kaputt = ["%00", "a%00b", "%ED%A0%80", "%F4%90%80%80", "%C0%AF", "%FF%FE", "%80", "%", "%zz", "%E2%80%AE123", "a".repeat(1_000_000)];
    for (const feld of FELDER) {
      for (const query of [...kaputt.flatMap((wert) => [`${feld}=${wert}`, `${feld}[]=${wert}`]), `${feld}[$ne]=x`]) {
        const antwort = await lesen(`/belege?${query}`);
        const name = `${query.slice(0, 60)}: ${antwort.text.slice(0, 200)}`;
        expect([200, 400], name).toContain(antwort.status);
        expect(antwort.text, name).not.toMatch(/postgres|drizzle|\bat \w+ \(|select |regexp_replace/i);
        if (antwort.status === 200) expect(antwort.json.total, name).toBe(0);
      }
    }
  },
  30_000,
);
