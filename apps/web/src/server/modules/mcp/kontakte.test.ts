import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Werkzeug kontakte (#1517): Kontakte nach Name, Nummer oder USt-IdNr. suchen, über den MCP-Endpunkt wie ein Assistent.
 * Geblättert wird in blaettern.test.ts. Alle Daten sind erfunden.
 */

/** Angaben am Kontakt, die nicht zur Antwort gehören */
const WEITERE_ANGABEN = {
  email: "rechnung@nordwerk.example",
  zweiteEmail: "mahnwesen@nordwerk.example",
  telefon: "+49 40 5550199",
  iban: "DE02120300000000202051",
  leitwegId: "04011000-1234512345-06",
  person: "Mara Quellmann",
  personEmail: "mara.quellmann@nordwerk.example",
  lieferort: "Lagerstraße 77",
};

describe.skipIf(!testDatabaseUrl)("MCP: Kontakte suchen (Postgres, #1517)", () => {
  let mcp: typeof import("./index.ts");
  let server: typeof import("./server.ts");
  let sql: postgres.Sql;
  let nordwerk: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    mcp = await import("./index.ts");
    server = await import("./server.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    server.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, contact_persons, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    const [row] =
      await sql`insert into contacts (name, kundennummer, lieferantennummer, adresszusatz, strasse, plz, ort, land, ust_id, is_customer, is_supplier,
        email, telefon, kommunikation, iban, leitweg_id, lieferanschriften, debitor_nr, hourly_rate_cents)
      values ('Nordwerk Software GmbH', 'K-1001', 'L-77', 'Haus B', 'Hafenstraße 5', '20457', 'Hamburg', 'DE', 'DE136695976', true, true,
        ${WEITERE_ANGABEN.email}, ${WEITERE_ANGABEN.telefon},
        ${JSON.stringify([
          { art: "email", wert: WEITERE_ANGABEN.email, zweck: "arbeit" },
          { art: "email", wert: WEITERE_ANGABEN.zweiteEmail, zweck: "rechnung" },
          { art: "telefon", wert: WEITERE_ANGABEN.telefon, zweck: "arbeit" },
        ])}::text::jsonb,
        ${WEITERE_ANGABEN.iban}, ${WEITERE_ANGABEN.leitwegId}, ${JSON.stringify([{ name: "Lager", strasse: WEITERE_ANGABEN.lieferort, plz: "21073", ort: "Harburg", land: "DE", vorgabe: true }])}::text::jsonb,
        10001, 12345) returning id`;
    nordwerk = row!.id as string;
    await sql`insert into contact_persons (contact_id, name, email, created_by) values (${nordwerk}, ${WEITERE_ANGABEN.person}, ${WEITERE_ANGABEN.personEmail}, ${actor})`;
    await sql`insert into contacts (name, kundennummer, ort, ust_id, is_customer, is_supplier, archived_at) values
      ('Rheinpixel GmbH', null, 'Köln', 'ATU12345678', false, true, null),
      ('Altbestand Software KG', 'K-0900', 'Berlin', '', true, false, now()),
      ('100% Kaffee', 'K-1002', 'Bremen', '', true, false, null)`;
  });

  async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
    return server.handleMcpRequest(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
  }

  async function token(scopes?: Parameters<typeof mcp.createMcpToken>[0]["scopes"]) {
    await mcp.setMcpEnabled(actor, true);
    return (await mcp.createMcpToken({ name: "Claude Code", days: 30, scopes }, new Date(), actor)).token;
  }

  interface Treffer {
    total: number;
    limit: number;
    offset: number;
    kontakte: Record<string, unknown>[];
  }
  type Ergebnis = { isError?: boolean; content: { text: string }[] };

  /** Ein Aufruf über den Endpunkt; `text` ist die Antwort, wie der Assistent sie liest */
  async function aufruf(zugang: string, args: Record<string, unknown>) {
    const { result } = (await (await rpc(zugang, "tools/call", { name: "kontakte", arguments: args })).json()) as { result: Ergebnis };
    return { fehler: result.isError === true, text: result.content[0]!.text };
  }
  async function suchen(suche: string, zugang?: string) {
    const { fehler, text } = await aufruf(zugang ?? (await token()), { suche });
    expect(fehler, text).toBe(false);
    return JSON.parse(text) as Treffer;
  }
  const namen = (t: Treffer) => t.kontakte.map((k) => k.name);

  it("findet nach Name, Kundennummer, Lieferantennummer und USt-IdNr. und nennt genau die erlaubten Felder", async () => {
    const zugang = await token();
    for (const suche of ["nordwerk", "K-1001", "k1001", "L-77", "DE136695976", "DE 136 695 976", "  Nordwerk  "]) {
      expect(await suchen(suche, zugang), suche).toEqual({
        total: 1,
        limit: 50,
        offset: 0,
        kontakte: [
          {
            id: nordwerk,
            name: "Nordwerk Software GmbH",
            kundennummer: "K-1001",
            lieferantennummer: "L-77",
            anschrift: { adresszusatz: "Haus B", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" },
            ustId: "DE136695976",
            kunde: true,
            lieferant: true,
            link: `http://localhost:3000/kontakte/${nordwerk}`,
          },
        ],
      });
    }
  });

  it("leere Angaben sind null; ein reiner Lieferant ist kein Kunde", async () => {
    expect((await suchen("rheinpixel")).kontakte).toMatchObject([
      {
        kundennummer: null,
        lieferantennummer: null,
        anschrift: { adresszusatz: null, strasse: null, plz: null, ort: "Köln", land: "DE" },
        ustId: "ATU12345678",
        kunde: false,
        lieferant: true,
      },
    ]);
  });

  it("nennt E-Mail, Telefon, IBAN und Ansprechpartner nicht, auch nicht verschachtelt", async () => {
    const { text } = await aufruf(await token(), { suche: "Nordwerk" });
    for (const [feld, wert] of Object.entries(WEITERE_ANGABEN)) expect(text, feld).not.toContain(wert);
    expect(text).not.toMatch(/e-?mail|telefon|iban|leitweg|kommunikation|lieferanschrift|stundensatz|debitor/i);
  });

  it("sucht in Name, Nummern und USt-IdNr.", async () => {
    const zugang = await token();
    for (const suche of [...Object.values(WEITERE_ANGABEN), "nordwerk.example", "5550199", "2051", "202051", "DE0212", "Quellmann", "Hamburg", "20457"])
      expect(await suchen(suche, zugang), suche).toMatchObject({ total: 0, kontakte: [] });
  });

  it("ordnet nach dem Namen und nennt das Land des Kontakts", async () => {
    // IDs in anderer Reihenfolge als die Namen
    await sql`insert into contacts (id, name, land) values ('00000000-0000-4000-8000-000000000001', 'Zeta Handel', 'AT'),
      ('00000000-0000-4000-8000-000000000002', 'Mitte Handel', 'DE'), ('00000000-0000-4000-8000-000000000003', 'Alpha Handel', 'FR')`;
    const { kontakte } = await suchen("handel");
    expect(kontakte.map((k) => [k.name, (k.anschrift as { land: string }).land])).toEqual([
      ["Alpha Handel", "FR"],
      ["Mitte Handel", "DE"],
      ["Zeta Handel", "AT"],
    ]);
  });

  it("lässt archivierte Kontakte weg, wie die Kontaktliste", async () => {
    expect(namen(await suchen("Software"))).toEqual(["Nordwerk Software GmbH"]);
    expect((await suchen("K-0900")).total).toBe(0);
  });

  it("nimmt % und _ wörtlich", async () => {
    const zugang = await token();
    expect(namen(await suchen("%", zugang))).toEqual(["100% Kaffee"]);
    expect((await suchen("_", zugang)).total).toBe(0);
  });

  it("lehnt unpassende Eingaben als Eingabefehler ab, ohne die Datenbank zu fragen", async () => {
    const zugang = await token();
    for (const args of [
      {},
      { suche: "" },
      { suche: "   " },
      { suche: "a".repeat(101) },
      { suche: "Nord\u0000werk" },
      { suche: ["Nordwerk"] },
      { suche: "Nordwerk", limit: 0 },
      { suche: "Nordwerk", limit: 201 },
      { suche: "Nordwerk", limit: 1.5 },
      { suche: "Nordwerk", offset: -1 },
    ]) {
      const { fehler, text } = await aufruf(zugang, args);
      expect(fehler, JSON.stringify(args)).toBe(true);
      expect(text, JSON.stringify(args)).toMatch(/Input validation error/);
    }
  });

  it("erscheint mit haben:lesen als lesendes Werkzeug; ein Token der REST-API, auch mit kontakte:lesen, kommt nicht heran", async () => {
    const liste = (await (await rpc(await token(), "tools/list")).json()) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    expect(liste.result.tools.find((t) => t.name === "kontakte")).toMatchObject({ annotations: { readOnlyHint: true } });

    const nurApi = await token(["kontakte:lesen"]);
    const antwort = await rpc(nurApi, "tools/call", { name: "kontakte", arguments: { suche: "Nordwerk" } });
    expect(antwort.status).toBe(403);
    expect(await antwort.text()).not.toContain("Nordwerk");
  });
});
