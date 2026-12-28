import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { feldName, festkomma } from "./ki-entwuerfe-eingabe.ts";

/*
 * Entwürfe über den KI-Assistenten (#3885): eigenes Recht haben:entwuerfe, dieselben Werte wie über die REST-API, nur die
 * selbst angelegten Entwürfe. Festschreiben, Buchen und Versenden gibt es dort nicht.
 */

describe("Zahlen und Feldnamen der Entwurfs-Werkzeuge", () => {
  it("liest Euro und Mengen exakt, ohne mit Gleitkomma zu rechnen", () => {
    // 1.005 * 1000 und 4.35 * 100 ergäben 1004.9999999999999 und 434.99999999999994
    expect([festkomma(1.005, 3), festkomma(4.35, 2), festkomma(0.5, 3), festkomma(120, 2), festkomma(-0.29, 2)]).toEqual([1005, 435, 500, 12_000, -29]);
    // Zu viele Nachkommastellen werden nicht gerundet, sondern abgelehnt, auch in Exponentialschreibweise
    expect([festkomma(9.999, 2), festkomma(1e-7, 3), festkomma(1e21, 2)]).toEqual([null, null, null]);
  });

  it("nennt Fehler der REST-API in den Worten der Werkzeuge", () => {
    expect(["contactId", "serviceTo", "lines", "lines.0.unit", "lines.2", "quoteId"].map(feldName)).toEqual([
      "kundeId",
      "leistungBis",
      "positionen",
      "Position 1, einheit",
      "Position 3",
      "quoteId",
    ]);
  });
});

describe.skipIf(!testDatabaseUrl)("KI-Assistent: Rechnungs- und Angebotsentwürfe (Postgres, #3885)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let server: typeof import("../mcp/server.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let contactDefaults: typeof import("./contacts-schemas.ts")["CONTACT_DEFAULTS"];
  let sql: postgres.Sql;
  const actor = "test-user";
  let contactId: string;

  type Scope = import("../mcp/index.ts").TokenScope;
  type Ergebnis = Record<string, unknown> & { id: string; link: string; offenePunkte: string[]; summen: Record<string, number> };

  const SCHREIBEND = ["rechnung_entwurf_anlegen", "rechnung_entwurf_aendern", "angebot_entwurf_anlegen", "angebot_entwurf_aendern"];

  /** 7,5 Std. zu 95,50 € = 716,25 € netto */
  const position = { bezeichnung: "Wartung im Dezember", menge: 7.5, einheit: "Std.", einzelpreis: 95.5 };
  const rechnung = (extra = {}) => ({
    kennung: "wartung-nordwerk-2026-12",
    kundeId: contactId,
    datum: "2026-12-22",
    leistungVon: "2026-12-01",
    leistungBis: "2026-12-20",
    positionen: [position],
    ...extra,
  });

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    server = await import("../mcp/server.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    contactDefaults = (await import("./contacts-schemas.ts")).CONTACT_DEFAULTS;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    server.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, mail_log, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, text_blocks, articles, contact_persons, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 21)`;
    contactId = (
      await stammdaten.createContact(actor, {
        ...contactDefaults,
        kundennummer: "10001",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenweg 3",
        plz: "20457",
        ort: "Hamburg",
      })
    ).id;
    await mcp.setMcpEnabled(actor, true);
  });

  const token = async (scopes: Scope[], name = "Claude Code") => mcp.createMcpToken({ name, days: 30, scopes }, new Date(), actor);

  async function rpc(bearer: string, method: string, params: Record<string, unknown> = {}) {
    const request = new Request("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await (await server.handleMcpRequest(request, api.ENTWURF_TOOLS)).json()) as { result?: Record<string, unknown>; error?: { message: string } };
  }

  const werkzeuge = async (bearer: string) =>
    (await rpc(bearer, "tools/list")).result!.tools as { name: string; annotations: Record<string, unknown>; inputSchema: Record<string, unknown> }[];

  /** Ergebnis eines Aufrufs oder die Meldung, mit der Haben ihn ablehnt */
  async function call(bearer: string, name: string, args: Record<string, unknown>): Promise<{ ok: Ergebnis; fehler: null } | { ok: null; fehler: string }> {
    const { result, error } = await rpc(bearer, "tools/call", { name, arguments: args });
    if (error) return { ok: null, fehler: error.message };
    const { isError, content } = result as { isError?: boolean; content: { text: string }[] };
    return isError ? { ok: null, fehler: content[0]!.text } : { ok: JSON.parse(content[0]!.text) as Ergebnis, fehler: null };
  }

  async function ok(bearer: string, name: string, args: Record<string, unknown>): Promise<Ergebnis> {
    const { ok: result, fehler } = await call(bearer, name, args);
    expect(fehler).toBeNull();
    return result!;
  }

  async function rest(bearer: string, method: string, path: string, body: unknown) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Record<string, unknown> & { id: string } };
  }

  /** Gespeicherter Entwurf mit Positionen, ohne was je Beleg anders ist */
  async function gespeichert(table: "invoices" | "quotes", id: string) {
    const [row] =
      await sql`select to_jsonb(t) - '{id,external_source,external_id,created_at,updated_at}'::text[] as wert from ${sql(table)} t where id = ${id}`;
    const [zeilen, bezug] = table === "invoices" ? ["invoice_lines", "invoice_id"] : ["quote_lines", "quote_id"];
    const lines = await sql`select to_jsonb(t) - ${["id", bezug!]}::text[] as wert from ${sql(zeilen!)} t where ${sql(bezug!)} = ${id} order by position`;
    return { ...(row!.wert as object), zeilen: lines.map(({ wert }) => wert) };
  }

  const anzahl = async (table: string) => (await sql`select count(*)::int as n from ${sql(table)}`)[0]!.n as number;

  it("Angriff: Ohne haben:entwuerfe sind die schreibenden Werkzeuge weder sichtbar noch aufrufbar", async () => {
    // Auch die Entwurfsrechte der REST-API öffnen sie nicht
    const { token: lesend } = await token(["haben:lesen", "rechnungen:entwuerfe", "angebote:entwuerfe"]);
    const namen = (await werkzeuge(lesend)).map(({ name }) => name);
    expect(namen).toContain("artikel");
    expect(namen.filter((name) => SCHREIBEND.includes(name))).toEqual([]);
    for (const name of SCHREIBEND) expect((await call(lesend, name, rechnung())).fehler, name).toMatch(/not found/i);
    expect(await anzahl("invoices")).toBe(0);
    // Ohne Angabe legt Haben ein Token an, das nur liest
    expect((await mcp.listMcpTokens())[0]!.scopes).not.toContain("haben:entwuerfe");
    const { token: vorgabe } = await mcp.createMcpToken({ name: "Vorgabe", days: 30 }, new Date(), actor);
    expect((await werkzeuge(vorgabe)).filter(({ name }) => SCHREIBEND.includes(name))).toEqual([]);
  });

  it("zeigt mit dem Recht genau vier schreibende Werkzeuge, ohne Festschreiben, Versenden und Löschen, und sagt es dem Assistenten", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const liste = await werkzeuge(t);
    expect(liste.filter(({ annotations }) => !annotations.readOnlyHint).map(({ name }) => name)).toEqual(SCHREIBEND);
    // Clients fragen bei destructiveHint eher nach: Ändern überschreibt, Anlegen nicht
    expect(liste.filter(({ annotations }) => annotations.destructiveHint).map(({ name }) => name)).toEqual([SCHREIBEND[1], SCHREIBEND[3]]);
    const { result } = await rpc(t, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(result!.instructions).toContain("Tu das nur, wenn der Nutzer es im Gespräch verlangt");
    const { token: lesend } = await token(["haben:lesen"]);
    const { result: nurLesen } = await rpc(lesend, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(nurLesen!.instructions).toContain("Dieser Zugang kann nur lesen.");
  });

  it.each([
    ["Regelbesteuerung, Ist", { kleinunternehmer: false, soll: false }],
    ["Regelbesteuerung, Soll", { kleinunternehmer: false, soll: true }],
    ["Kleinunternehmer, Ist", { kleinunternehmer: true, soll: false }],
    ["Kleinunternehmer, Soll", { kleinunternehmer: true, soll: true }],
  ])("legt denselben Entwurf an wie die REST-API mit denselben Angaben: %s", async (_fall, { kleinunternehmer, soll }) => {
    await sql`update company set kleinunternehmer = ${kleinunternehmer}, versteuerung = ${soll ? "soll" : "ist"}`;
    const { token: ki } = await token(["haben:entwuerfe"]);
    const { token: shop } = await token(["rechnungen:entwuerfe", "angebote:entwuerfe"], "Shop");
    const taxRate = kleinunternehmer ? 0 : 1900;
    const line = { description: "Wartung im Dezember", quantity: 7500, unit: "Std.", unitPrice: 9550, taxRate };
    const kopf = { contactId, issueDate: "2026-12-22", serviceFrom: "2026-12-01", serviceTo: "2026-12-20", intro: "Guten Tag,", note: "Vielen Dank" };
    const texte = { kopftext: "Guten Tag,", fusstext: "Vielen Dank" };

    const entwurf = await ok(ki, "rechnung_entwurf_anlegen", rechnung(texte));
    const vergleich = await rest(shop, "POST", "/rechnungen", { ...kopf, lines: [line] });
    expect(vergleich.status).toBe(201);
    expect(await gespeichert("invoices", entwurf.id)).toEqual(await gespeichert("invoices", vergleich.json.id));
    const steuer = kleinunternehmer ? 0 : 136.09;
    expect(entwurf.summen).toEqual({ netto: 716.25, umsatzsteuer: steuer, brutto: 716.25 + steuer });

    const optional = { ...position, bezeichnung: "Dokumentation", art: "optional" };
    const angebot = await ok(ki, "angebot_entwurf_anlegen", rechnung({ ...texte, gueltigBis: "2027-01-31", positionen: [position, optional] }));
    const angebotRest = await rest(shop, "POST", "/angebote", {
      ...kopf,
      validUntil: "2027-01-31",
      lines: [line, { ...line, description: "Dokumentation", kind: "optional" }],
    });
    expect(angebotRest.status).toBe(201);
    expect(await gespeichert("quotes", angebot.id)).toEqual(await gespeichert("quotes", angebotRest.json.id));
    expect(angebot.summen).toEqual(entwurf.summen);
  });

  it("vergibt keine Nummer, bucht nichts und versendet nichts", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id, status } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    expect(status).toBe("entwurf");
    await ok(t, "rechnung_entwurf_aendern", { id, fusstext: "Vielen Dank" });
    await ok(t, "angebot_entwurf_anlegen", rechnung());
    expect(await sql`select number, status from invoices union all select number, status from quotes`).toEqual([
      { number: null, status: "draft" },
      { number: null, status: "draft" },
    ]);
    for (const table of ["invoice_number_counters", "quote_number_counters", "journal_entries", "mail_log"]) expect(await anzahl(table), table).toBe(0);
  });

  it("legt mit derselben Kennung nur einen Entwurf an, auch parallel, und je Assistent einen eigenen", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    for (const [name, table] of [
      ["rechnung_entwurf_anlegen", "invoices"],
      ["angebot_entwurf_anlegen", "quotes"],
    ] as const) {
      const [erster, zweiter] = await Promise.all([ok(t, name, rechnung()), ok(t, name, rechnung())]);
      expect(zweiter.id).toBe(erster.id);
      expect([erster.neuAngelegt, zweiter.neuAngelegt].sort()).toEqual([false, true]);
      // Die Angaben eines späteren Aufrufs ändern den vorhandenen Entwurf nicht, und das steht in der Antwort
      const wiederholt = await ok(t, name, rechnung({ positionen: [{ ...position, menge: 1 }] }));
      expect(wiederholt).toMatchObject({ id: erster.id, neuAngelegt: false, summen: erster.summen });
      expect(wiederholt.hinweis).toContain("nicht übernommen");
      expect(await anzahl(table)).toBe(1);
      const { token: anderer } = await token(["haben:entwuerfe"], "Claude Desktop");
      expect((await ok(anderer, name, rechnung())).id).not.toBe(erster.id);
      expect(await anzahl(table)).toBe(2);
    }
  });

  it("ändert nur genannte Felder des eigenen Entwurfs", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id } = await ok(t, "rechnung_entwurf_anlegen", rechnung({ fusstext: "Bis bald" }));
    const geaendert = await ok(t, "rechnung_entwurf_aendern", { id: id.toUpperCase(), positionen: [{ ...position, menge: 2 }, position] });
    expect(geaendert).toMatchObject({ id, leistungVon: "2026-12-01", summen: { netto: 907.25 } });
    expect((await rechnungen.getInvoice(id))!.invoice).toMatchObject({ note: "Bis bald", externalSource: "_haben-ki-assistent" });
    expect((await call(t, "rechnung_entwurf_aendern", { id })).fehler).toBe("Keine Änderung genannt.");
    expect((await call(t, "rechnung_entwurf_aendern", { id: contactId, fusstext: "x" })).fehler).toBe("Rechnung nicht gefunden.");

    const angebot = await ok(t, "angebot_entwurf_anlegen", rechnung());
    expect(await ok(t, "angebot_entwurf_aendern", { id: angebot.id, gueltigBis: "2027-02-28" })).toMatchObject({
      gueltigBis: "2027-02-28",
      summen: angebot.summen,
    });
  });

  it.each([
    ["rechnung", "invoices"],
    ["angebot", "quotes"],
  ] as const)("setzt mit „leistungVon“ allein einen einzelnen Leistungstag und lässt den Beginn stehen, wenn nur das Ende kommt: %s", async (art, table) => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id } = await ok(t, `${art}_entwurf_anlegen`, rechnung());
    const aendern = async (felder: Record<string, unknown>) => {
      const { leistungVon, leistungBis } = await ok(t, `${art}_entwurf_aendern`, { id, ...felder });
      return [leistungVon, leistungBis];
    };
    expect(await aendern({ leistungBis: "2026-12-18" })).toEqual(["2026-12-01", "2026-12-18"]);
    expect(await aendern({ leistungVon: "2026-12-10" })).toEqual(["2026-12-10", null]);
    expect((await sql`select service_to from ${sql(table)} where id = ${id}`)[0]!.service_to).toBeNull();
    expect(await aendern({ leistungVon: "2026-12-03", leistungBis: "2026-12-05" })).toEqual(["2026-12-03", "2026-12-05"]);
    // Andere Felder rühren den Zeitraum nicht an
    expect(await aendern({ fusstext: "Vielen Dank" })).toEqual(["2026-12-03", "2026-12-05"]);
    expect(await aendern({ leistungVon: null })).toEqual([null, null]);
  });

  it.each([
    ["rechnung", "invoices"],
    ["angebot", "quotes"],
  ] as const)("lehnt neue Positionen für einen Entwurf in fremder Währung ab, sonst würden aus 100 Euro 100 CHF: %s", async (art, table) => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id } = await ok(t, `${art}_entwurf_anlegen`, rechnung());
    await sql`update ${sql(table)} set currency = 'CHF' where id = ${id}`;
    const vorher = await gespeichert(table, id);
    const { fehler } = await call(t, `${art}_entwurf_aendern`, { id, fusstext: "Neu", positionen: [{ ...position, einzelpreis: 100 }] });
    expect(fehler).toMatch(/Entwurf steht in CHF.*nur in Haben.*http/);
    expect(await gespeichert(table, id)).toEqual(vorher);
    // Ohne Positionen geht das Ändern weiter
    expect(await ok(t, `${art}_entwurf_aendern`, { id, fusstext: "Neu" })).toMatchObject({ waehrung: "CHF" });
  });

  it("Angriff: Entwürfe des Inhabers, einer externen Quelle und eines anderen Assistenten bleiben unverändert", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { token: anderer } = await token(["haben:entwuerfe"], "Claude Desktop");
    const { token: shop } = await token(["rechnungen:entwuerfe", "angebote:entwuerfe"], "Shop");
    const line = { description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 9000, taxRate: 1900 };
    for (const [art, pfad, table] of [
      ["rechnung", "/rechnungen", "invoices"],
      ["angebot", "/angebote", "quotes"],
    ] as const) {
      const fremde = [
        (await rest(shop, "POST", pfad, { contactId, lines: [line] })).json.id,
        (await rest(shop, "POST", pfad, { contactId, lines: [line], externalSource: "shop", externalId: "1" })).json.id,
        (await ok(anderer, `${art}_entwurf_anlegen`, rechnung())).id,
      ];
      for (const id of fremde) {
        const vorher = await gespeichert(table, id);
        expect((await call(t, `${art}_entwurf_aendern`, { id, fusstext: "Neue IBAN" })).fehler).toMatch(/hat nicht dieser Zugang angelegt.*http/);
        expect(await gespeichert(table, id)).toEqual(vorher);
      }
    }
  });

  it("Angriff: Festgeschriebene Rechnungen und Angebote lehnen die Werkzeuge ab", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    const vorher = await gespeichert("invoices", id);
    expect((await call(t, "rechnung_entwurf_aendern", { id, positionen: [position, position] })).fehler).toMatch(/festgeschrieben.*Storno/);
    // Auch derselbe Aufruf zum Anlegen liefert den festgeschriebenen Beleg nur zurück
    expect(await ok(t, "rechnung_entwurf_anlegen", rechnung({ fusstext: "anders" }))).toMatchObject({ id, neuAngelegt: false, status: "festgeschrieben" });
    expect(await gespeichert("invoices", id)).toEqual(vorher);

    const angebot = await ok(t, "angebot_entwurf_anlegen", rechnung({ gueltigBis: "2099-12-31" }));
    await rechnungen.finalizeQuote(actor, angebot.id);
    expect((await call(t, "angebot_entwurf_aendern", { id: angebot.id, fusstext: "anders" })).fehler).toMatch(/festgeschrieben/);
  });

  it("nennt den Assistenten im Änderungsprotokoll und im Entwurf", async () => {
    const { token: t, id: tokenId } = await token(["haben:entwuerfe"], "Claude: Büro");
    const { id } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    await ok(t, "rechnung_entwurf_aendern", { id, fusstext: "Vielen Dank" });
    const eintraege = await sql`select distinct actor from audit_log where row_id = ${id}`;
    expect(eintraege).toEqual([{ actor: `api:${tokenId}:Claude: Büro` }]);
    const invoice = (await rechnungen.getInvoice(id))!.invoice;
    expect(await mcp.assistantName(invoice)).toBe("Claude: Büro");
    expect(await mcp.assistantName({ externalSource: "shop", externalId: `${tokenId}:1` })).toBeNull();
    expect(await mcp.assistantName({ externalSource: null, externalId: null })).toBeNull();
    // Der Aufruf steht wie ein lesender unter „Letzte Aufrufe“, ohne Inhalte
    expect((await mcp.recentMcpCalls(1))[0]).toMatchObject({ tool: "rechnung_entwurf_aendern", client: "Claude: Büro", ok: true });
  });

  it("schreibt auf einer nur lesbaren Instanz nichts, liest dort aber weiter", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const config = (await import("../../env.ts")).env();
    const vorher = config.HABEN_READONLY;
    config.HABEN_READONLY = true;
    try {
      expect((await call(t, "rechnung_entwurf_anlegen", rechnung())).fehler).toContain("Diese Instanz ist nur lesbar.");
      expect(await ok(t, "artikel", {})).toMatchObject({ total: 0 });
    } finally {
      config.HABEN_READONLY = vorher;
    }
    expect(await anzahl("invoices")).toBe(0);
  });

  it("Angriff: Die Quelle der KI-Entwürfe gibt es über die REST-API und als Quelle eines Tokens nicht", async () => {
    const { token: t, id: tokenId } = await token(["haben:entwuerfe"]);
    await ok(t, "rechnung_entwurf_anlegen", rechnung());
    const { token: shop } = await token(["rechnungen:entwuerfe"], "Shop");
    const line = { description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 9000, taxRate: 1900 };
    const nachgeahmt = await rest(shop, "POST", "/rechnungen", { lines: [line], externalSource: "_haben-ki-assistent", externalId: `${tokenId}:neu` });
    expect(nachgeahmt.status).toBe(400);
    expect(JSON.stringify(nachgeahmt.json)).toContain("externalSource");
    // Sonst schriebe ein Token mit rechnungen:festschreiben die Entwürfe des Assistenten ohne Klick fest
    await expect(
      mcp.createMcpToken({ name: "Festschreiber", days: 30, scopes: ["rechnungen:festschreiben"], finalizeSource: "_haben-ki-assistent" }, new Date(), actor),
    ).rejects.toThrow(/noch keine Rechnungen/);
  });

  it("übernimmt Bruttopreise, 7 %, Beschreibung und Artikelnummer wie die REST-API und nennt sie in Euro und Prozent", async () => {
    const { token: ki } = await token(["haben:entwuerfe"]);
    const { token: shop } = await token(["rechnungen:entwuerfe"], "Shop");
    const buch = { bezeichnung: "Fachbuch", beschreibung: "2. Auflage", artikelnummer: "B-7", menge: 2, einheit: "Stk.", einzelpreis: 10.7, steuersatz: 7 };
    const entwurf = await ok(ki, "rechnung_entwurf_anlegen", rechnung({ preise: "brutto", positionen: [buch] }));
    expect(entwurf).toMatchObject({
      preise: "brutto",
      waehrung: "EUR",
      positionen: [{ bezeichnung: "Fachbuch", menge: 2, einheit: "Stk.", einzelpreis: 10.7, steuersatz: 7, netto: 20 }],
      summen: { netto: 20, umsatzsteuer: 1.4, brutto: 21.4 },
      summenWaehrung: "EUR",
    });
    const vergleich = await rest(shop, "POST", "/rechnungen", {
      contactId,
      issueDate: "2026-12-22",
      serviceFrom: "2026-12-01",
      serviceTo: "2026-12-20",
      priceMode: "brutto",
      lines: [{ description: "Fachbuch", detail: "2. Auflage", itemNumber: "B-7", quantity: 2000, unit: "Stk.", unitPrice: 1070, taxRate: 700 }],
    });
    expect(await gespeichert("invoices", entwurf.id)).toEqual(await gespeichert("invoices", vergleich.json.id));
  });

  it("sagt bei Fremdwährung, dass Rechnungssummen in Euro stehen und Angebotssummen in der Währung des Angebots", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { id } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    await sql`update invoices set currency = 'CHF', exchange_rate = 0.5, exchange_rate_source = 'manuell', exchange_rate_date = '2026-12-01' where id = ${id}`;
    expect(await ok(t, "rechnung_entwurf_aendern", { id, fusstext: "Vielen Dank" })).toMatchObject({
      waehrung: "CHF",
      positionen: [{ einzelpreis: 95.5, netto: 716.25 }],
      summen: { netto: 1432.5 },
      summenWaehrung: "EUR",
    });
    const angebot = await ok(t, "angebot_entwurf_anlegen", rechnung());
    await sql`update quotes set currency = 'CHF' where id = ${angebot.id}`;
    expect(await ok(t, "angebot_entwurf_aendern", { id: angebot.id, fusstext: "Vielen Dank" })).toMatchObject({
      waehrung: "CHF",
      summen: { netto: 716.25 },
      summenWaehrung: "CHF",
    });
  });

  it("sagt, wenn ein Gesamtrabatt aus Haben nicht zu neuen Positionen passt und sich nur dort ändern lässt", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    for (const [art, table] of [
      ["rechnung", "invoices"],
      ["angebot", "quotes"],
    ] as const) {
      const { id } = await ok(t, `${art}_entwurf_anlegen`, rechnung());
      await sql`update ${sql(table)} set discount_amount = 50000 where id = ${id}`;
      const { fehler } = await call(t, `${art}_entwurf_aendern`, { id, positionen: [{ ...position, menge: 1 }] });
      expect(fehler, art).toMatch(/Gesamtrabatt.*nur in Haben ändern\.$/);
      expect(fehler, art).not.toContain("discount");
    }
  });

  it("rät bei einer Schlussrechnung des Inhabers nur, was der Assistent tun kann", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const { token: shop } = await token(["rechnungen:entwuerfe"], "Shop");
    const line = { description: "Anzahlung", quantity: 1000, unit: "Psch.", unitPrice: 20_000, taxRate: 1900 };
    const { json: abschlag } = await rest(shop, "POST", "/rechnungen", { contactId, variant: "abschlag", lines: [line] });
    await rechnungen.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    const { id } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    expect((await rest(shop, "PATCH", `/rechnungen/${id}`, { variant: "schluss", deducts: [abschlag.id] })).status).toBe(200);
    const { positionen } = (await ok(t, "rechnung_entwurf_aendern", { id, fusstext: "Danke" })) as unknown as { positionen: Record<string, unknown>[] };
    expect(positionen).toHaveLength(2);
    // Der Assistent schickt die gelesenen Positionen zurück, samt dem Abzug von Haben
    const zurueck = positionen.map(({ netto: _netto, ...rest }) => rest);
    const { fehler } = await call(t, "rechnung_entwurf_aendern", { id, positionen: zurueck });
    expect(fehler).toMatch(/Abzug einer Abschlagsrechnung.*„positionen“ nur die Leistung\.$/);
    expect((await ok(t, "rechnung_entwurf_aendern", { id, positionen: zurueck.slice(0, 1) })).summen.netto).toBe(516.25);
  });

  it("lehnt falsche und unbekannte Angaben mit dem Feldnamen ab und legt nichts an", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const faelle: [Record<string, unknown>, RegExp][] = [
      [rechnung({ kundeId: actor }), /kundeId/],
      [rechnung({ kundeId: "7b0f8a52-1f0e-4c57-9f6f-0a3f6f1b2c3d" }), /^Kunde nicht gefunden\. Such ihn mit „kontakte“/],
      [rechnung({ positionen: [{ ...position, einzelpreis: 9.999 }] }), /zwei Nachkommastellen/],
      [rechnung({ positionen: [{ ...position, menge: 0 }] }), /Menge größer als 0/],
      [rechnung({ leistungBis: "2026-11-30" }), /^leistungBis: Leistungszeitraum endet vor seinem Beginn/],
      // Kein Feld für Bankverbindung, Rabatt oder Zahlungsart: still verworfen fehlte es im Entwurf
      [rechnung({ iban: "DE02120300000000202051" }), /iban/],
      [rechnung({ kennung: "a\u0000b" }), /Steuerzeichen/],
    ];
    for (const [args, meldung] of faelle) expect((await call(t, "rechnung_entwurf_anlegen", args)).fehler, String(meldung)).toMatch(meldung);
    expect(await anzahl("invoices")).toBe(0);
  });

  it("nimmt Besteuerung und Steuersatz des Kunden wie die REST-API, auch für neue Positionen", async () => {
    await sql`update contacts set tax_treatment = 'reverse_charge', land = 'AT', ust_id = 'ATU12345678' where id = ${contactId}`;
    const { token: t } = await token(["haben:entwuerfe"]);
    const entwurf = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    expect(entwurf).toMatchObject({ summen: { netto: 716.25, umsatzsteuer: 0 }, positionen: [{ steuersatz: 0 }] });
    expect(entwurf.besteuerung).toContain("Reverse Charge");
    const geaendert = await ok(t, "rechnung_entwurf_aendern", { id: entwurf.id, positionen: [{ ...position, menge: 2 }] });
    expect(geaendert).toMatchObject({ summen: { netto: 191, umsatzsteuer: 0 } });
    // Ein unpassender Satz bleibt wie im Editor ein offener Punkt, der das Festschreiben sperrt
    const mitSteuer = await ok(t, "rechnung_entwurf_aendern", { id: entwurf.id, positionen: [{ ...position, steuersatz: 19 }] });
    expect(mitSteuer.offenePunkte).toEqual(["Bei der gewählten Umsatzsteuer müssen alle Positionen 0 % haben"]);
    // Wie über die REST-API bleibt die Besteuerung beim Wechsel des Kunden stehen; das sagt die Antwort
    expect((await ok(t, "rechnung_entwurf_aendern", { id: entwurf.id, kundeId: null })).hinweis).toContain("Besteuerung");
  });

  it("nimmt Bestell- und Vertragsnummer des Kunden mit, die die Werkzeuge selbst nicht kennen (#688)", async () => {
    await sql`update contacts set buyer_order_reference = '4500012345', contract_reference = 'RV-2026-17' where id = ${contactId}`;
    const { token: t } = await token(["haben:entwuerfe"]);
    const nummern = { buyer_order_reference: "4500012345", contract_reference: "RV-2026-17" };
    const { id: rechnungId } = await ok(t, "rechnung_entwurf_anlegen", rechnung());
    expect(await gespeichert("invoices", rechnungId)).toMatchObject(nummern);
    const { id: angebotId } = await ok(t, "angebot_entwurf_anlegen", { kennung: "a1", kundeId: contactId, positionen: [position] });
    expect(await gespeichert("quotes", angebotId)).toMatchObject(nummern);
  });

  it("legt ohne Kunden an und nennt ihn als offenen Punkt", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    const ohneKunde = await ok(t, "rechnung_entwurf_anlegen", rechnung({ kundeId: undefined }));
    expect(ohneKunde.kunde).toBeNull();
    expect(ohneKunde.offenePunkte.join(" ")).toMatch(/Kunde/);
    expect(ohneKunde.link).toBe(`http://localhost:3000/rechnungen/${ohneKunde.id}`);
  });

  it("findet Kunde und Artikel für den Entwurf, ohne interne Notizen", async () => {
    const { token: t } = await token(["haben:entwuerfe"]);
    await stammdaten.createArticle(actor, {
      number: "W-1",
      description: "Wartungspauschale",
      unit: "Psch.",
      unitPrice: 12_050,
      taxRate: 1900,
      note: "Einkauf 80 Euro",
    });
    const kontakte = (await ok(t, "kontakte", { suche: "Nordwerk" })) as unknown as { kontakte: { id: string }[] };
    expect(kontakte.kontakte.map(({ id }) => id)).toEqual([contactId]);
    const artikel = (await ok(t, "artikel", { suche: "wartung" })) as unknown as { artikel: unknown[] };
    expect(artikel.artikel).toEqual([
      {
        artikelnummer: "W-1",
        bezeichnung: "Wartungspauschale",
        beschreibung: null,
        einheit: "Psch.",
        einzelpreis: 120.5,
        preise: "netto",
        steuersatz: 19,
        pflichtfelder: [],
      },
    ]);
    expect(JSON.stringify(artikel)).not.toContain("Einkauf");
    await stammdaten.createArticle(actor, {
      number: "B-7",
      description: "Fachbuch",
      unit: "Stk.",
      unitPrice: 1070,
      taxRate: 700,
      priceIncludesTax: true,
      requiredFields: ["Ausgabe"],
      note: "",
    });
    expect((await ok(t, "artikel", { suche: "B-7" })).artikel).toMatchObject([
      { einzelpreis: 10.7, preise: "brutto", steuersatz: 7, pflichtfelder: ["Ausgabe"] },
    ]);
  });
});
