import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { GGF, MINIJOB, nurErlaubtes } from "./test-lohn.ts";

/*
 * Werkzeug sv_meldungen (#1517): Beitragsnachweise und Meldungen wie auf der Seite Personal › SV-Meldeportal, ohne
 * Beträge und Formularfelder. Alle Daten sind erfunden.
 */

const HEUTE = "2026-10-23";
const ZAHLEN = ["total", "limit", "offset"];
const NACHWEIS = "beitragsnachweis:2026-10:98000006";

interface Meldung {
  art: string;
  titel: string;
  monat: string;
  frist: string | null;
  status: string;
  abgegebenAm: string | null;
  ueberfaellig: boolean;
  hinweis?: string;
  link: string;
}
interface Antwort {
  total: number;
  meldungen: Meldung[];
  hinweis?: string;
  link: string;
}

describe.skipIf(!testDatabaseUrl)("MCP: SV-Meldungen (Postgres, #1517)", () => {
  let sql: postgres.Sql;
  let mcp: typeof import("./index.ts");
  let server: typeof import("./server.ts");
  let tools: typeof import("./tools.ts");
  let lohn: typeof import("../lohn/index.ts");
  let sv: typeof import("../sv-meldungen/index.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    mcp = await import("./index.ts");
    server = await import("./server.ts");
    tools = await import("./tools.ts");
    lohn = await import("../lohn/index.ts");
    sv = await import("../sv-meldungen/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    server.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, sv_portal_filings, payslip_cancellations, payslips, payroll_runs, employees, journal_lines,
      journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht Software GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR04', 'soll', 'gmbh')`;
  });

  const meldungen = async (zeitraum: string, today = HEUTE, args: Record<string, unknown> = {}) => {
    const werkzeug = tools.MCP_TOOLS.find((t) => t.name === "sv_meldungen")!;
    return JSON.parse(JSON.stringify(await werkzeug.run({ zeitraum, limit: 50, offset: 0, ...args } as never, { today }))) as Antwort;
  };

  /** Oktober abgerechnet und festgeschrieben */
  async function oktober(...personen: (typeof MINIJOB)[]) {
    const ids = [];
    for (const p of personen) ids.push(await lohn.saveEmployee(actor, null, p));
    await lohn.abrechnen(actor, { year: 2026, month: 10, zahltag: "2026-10-28" });
    for (const p of await sql<{ id: string }[]>`select id from payslips where locked_at is null`) await lohn.festschreiben(actor, { id: p.id }, HEUTE);
    return ids;
  }

  it("nennt je Eintrag genau Art, Titel, Monat, Frist, Stand und Link", async () => {
    await oktober(MINIJOB, GGF);
    const seite = await sv.ausfuellliste(2026, 10, HEUTE);
    const link = "http://localhost:3000/sv-meldeportal?jahr=2026&monat=10";
    const offen = { monat: "2026-10", status: "offen", abgegebenAm: null, ueberfaellig: false, link };
    expect(await meldungen("2026-10")).toEqual({
      zeitraum: "2026-10",
      total: 3,
      limit: 50,
      offset: 0,
      meldungen: [
        {
          ...offen,
          art: "beitragsnachweis",
          titel: "Beitragsnachweis Oktober 2026 · Minijob-Zentrale",
          frist: seite.beitragsnachweise[0]!.termine.nachweisBis,
        },
        { ...offen, art: "anmeldung", titel: "Anmeldung Mia Aushilfe (Beginn 01.10.2026)", frist: seite.meldungen[0]!.frist },
        {
          ...offen,
          art: "sofortmeldung",
          titel: "Sofortmeldung Mia Aushilfe (Beginn 01.10.2026)",
          frist: null,
          hinweis: expect.stringContaining("bestimmten Branchen"),
        },
      ],
      link,
    });
  });

  it("Datenschutz: keine Angabe und kein Betrag zu einer Person, auch nicht aus Notiz und Protokoll", async () => {
    const [id] = await oktober(
      { ...MINIJOB, beitragsgruppen: "6500" },
      { ...MINIJOB, vorname: "Nora", nachname: "Zweite", monatsgehalt: 456_78, austritt: "2026-10-31" },
    );
    const pdf = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
    await sv.vermerken(actor, { gegenstand: NACHWEIS, datum: "2026-10-20", notiz: "Notiz mit Diagnose" }, HEUTE, {
      bytes: pdf,
      filename: "protokoll-aushilfe.pdf",
    });
    await sv.vermerken(actor, { gegenstand: `anmeldung:${id}:2026-10-01`, datum: "2026-10-21", notiz: "Notiz mit Diagnose" }, HEUTE);
    // Die Hinweise der Seite nennen Schlüssel und Namen, die Formulare alles Übrige
    const seite = JSON.stringify(await sv.ausfuellliste(2026, 10, HEUTE));
    for (const wert of [MINIJOB.svNummer!, MINIJOB.strasse!, "03.02.2001", "Beitragsgruppenschlüssel"]) expect(seite).toContain(wert);

    for (const zeitraum of ["2026-10", "2026"]) {
      const text = JSON.stringify(await meldungen(zeitraum, "2027-03-01"));
      await nurErlaubtes(sql, text, ZAHLEN, ["Diagnose", "protokoll", "6500", "6100", "109", "431143111", "Beitragsgruppe", "60/145/12345"]);
    }
  });

  it("Stand wie auf der Seite: offen, abgegeben, geändert seit Abgabe, zurückgenommen", async () => {
    await oktober(MINIJOB);
    const nachweis = async (today = HEUTE) => {
      const m = (await meldungen("2026-10", today)).meldungen[0]!;
      const { stand } = (await sv.ausfuellliste(2026, 10, today)).beitragsnachweise[0]!;
      expect([m.status !== "offen", m.status === "geaendert_seit_abgabe"]).toEqual([stand.abgegeben, stand.geaendert]);
      return [m.status, m.abgegebenAm, m.ueberfaellig];
    };
    expect(await nachweis()).toEqual(["offen", null, false]);
    expect(await nachweis("2026-11-15")).toEqual(["offen", null, true]);
    const vermerk = await sv.vermerken(actor, { gegenstand: NACHWEIS, datum: "2026-10-20", notiz: "" }, HEUTE);
    expect(await nachweis("2026-11-15")).toEqual(["abgegeben", "2026-10-20", false]);
    const [p] = await sql<{ id: string }[]>`select id from payslips`;
    await lohn.stornieren(actor, { id: p!.id }, HEUTE);
    expect(await nachweis("2026-11-15")).toEqual(["geaendert_seit_abgabe", "2026-10-20", true]);
    await sv.zuruecknehmen(actor, { id: vermerk, grund: "Irrtum" }, HEUTE);
    expect(await nachweis("2026-11-15")).toEqual(["offen", null, true]);
  });

  it("nach einer Korrektur im Portal zählt der letzte Vermerk; der Grund einer Rücknahme bleibt auf der Seite", async () => {
    await oktober(MINIJOB);
    await sv.vermerken(actor, { gegenstand: NACHWEIS, datum: "2026-10-20", notiz: "" }, HEUTE);
    const zweiter = await sv.vermerken(actor, { gegenstand: NACHWEIS, datum: "2026-10-22", notiz: "" }, HEUTE);
    expect((await meldungen("2026-10")).meldungen[0]).toMatchObject({ status: "abgegeben", abgegebenAm: "2026-10-22" });
    await sv.zuruecknehmen(actor, { id: zweiter, grund: "Grund mit Diagnose" }, HEUTE);
    const a = await meldungen("2026-10");
    expect(a.meldungen[0]).toMatchObject({ status: "abgegeben", abgegebenAm: "2026-10-20" });
    await nurErlaubtes(sql, JSON.stringify(a), ZAHLEN, ["Diagnose"]);
  });

  it("am Tag der Frist ist noch nichts überfällig", async () => {
    await oktober(MINIJOB);
    const { frist } = (await meldungen("2026-10")).meldungen[0]!;
    expect((await meldungen("2026-10", frist!)).meldungen[0]).toMatchObject({ art: "beitragsnachweis", ueberfaellig: false });
    expect((await meldungen("2026-10", "2026-10-31")).meldungen[0]).toMatchObject({ ueberfaellig: true });
  });

  it("ohne Lohn in Haben behauptet der Hinweis keine bisherige Lohnabrechnung", async () => {
    const a = await meldungen("2026-08");
    expect(a).toMatchObject({ total: 0, meldungen: [] });
    expect(a.hinweis ?? "").not.toContain("bisherige Lohnabrechnung");
  });

  it("ein ganzes Jahr: ab dem ersten Lohnlauf, nach Monat, Künftiges offen, aber nicht überfällig", async () => {
    // Seit 2025 beschäftigt, in Haben abgerechnet erst ab Oktober 2026
    await oktober({ ...MINIJOB, eintritt: "2025-03-01" });
    const a = await meldungen("2026");
    expect(a.meldungen.map((m) => [m.monat, m.art, m.status, m.ueberfaellig])).toEqual([
      ["2026-10", "beitragsnachweis", "offen", false],
      ["2026-11", "beitragsnachweis", "offen", false],
      ["2026-12", "beitragsnachweis", "offen", false],
      ["2026-12", "jahresmeldung", "offen", false],
    ]);
    expect(a.hinweis).toContain("ab Oktober 2026");
    expect(a.link).toBe("http://localhost:3000/sv-meldeportal?jahr=2026");
    // Dieselben offenen Fristen wie unter Fristen; die Sofortmeldung führt Haben ohne Frist
    const fristen = (await sv.svFristen(HEUTE, "2026-12-31")).filter((f) => !f.erledigt);
    expect(a.meldungen.map((m) => [m.titel, m.frist]).sort()).toEqual(fristen.map((f) => [f.titel, f.datum]).sort());

    expect(await meldungen("2026-08")).toMatchObject({ total: 0, meldungen: [], hinweis: expect.stringContaining("ab Oktober 2026") });
    expect(await meldungen("2027")).not.toHaveProperty("hinweis");
  });

  it("vor dem ersten Lohnlauf steht, was der Nutzer trotzdem vermerkt hat", async () => {
    const [id] = await oktober({ ...MINIJOB, eintritt: "2026-08-01" });
    await sv.vermerken(actor, { gegenstand: `anmeldung:${id}:2026-08-01`, datum: "2026-08-10", notiz: "" }, HEUTE);
    expect((await meldungen("2026-08")).meldungen).toMatchObject([{ art: "anmeldung", status: "abgegeben", abgegebenAm: "2026-08-10" }]);
  });

  it("blättert über alle Monate in fester Reihenfolge", async () => {
    await oktober(MINIJOB, { ...MINIJOB, vorname: "Nora" });
    const alle = (await meldungen("2026")).meldungen;
    const seiten = [];
    for (let offset = 0; offset < alle.length; offset += 3) seiten.push(...(await meldungen("2026", HEUTE, { limit: 3, offset })).meldungen);
    expect(seiten).toEqual(alle);
    expect(alle.map((m) => m.monat)).toEqual(alle.map((m) => m.monat).sort());
  });

  it("über den Endpunkt: nur mit haben:lesen, nur lesend, ungültige Eingaben mit Meldung", async () => {
    await oktober(MINIJOB);
    await mcp.setMcpEnabled(actor, true);
    const rpc = (token: string, method: string, params: Record<string, unknown> = {}) =>
      server.handleMcpRequest(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );
    const { token } = await mcp.createMcpToken({ name: "Claude Code", days: 30 }, new Date(), actor);
    const liste = (await (await rpc(token, "tools/list")).json()) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    expect(liste.result.tools.find((t) => t.name === "sv_meldungen")).toMatchObject({ annotations: { readOnlyHint: true } });
    const aufruf = async (args: Record<string, unknown>) =>
      (
        (await (await rpc(token, "tools/call", { name: "sv_meldungen", arguments: args })).json()) as {
          result: { isError?: boolean; content: { text: string }[] };
        }
      ).result;
    const ok = await aufruf({ zeitraum: "2026" });
    expect(ok.isError).toBeFalsy();
    await nurErlaubtes(sql, ok.content[0]!.text, ZAHLEN);
    for (const args of [{}, { zeitraum: "2026-Q4" }, { zeitraum: "2026-00" }, { zeitraum: "1999" }, { zeitraum: "2026", limit: 0 }]) {
      const r = await aufruf(args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.content[0]!.text).toMatch(/Input validation error/);
    }

    const ohneRecht = await mcp.createMcpToken({ name: "Automation", days: 30, scopes: ["kontakte:lesen"] }, new Date(), actor);
    const abgelehnt = await rpc(ohneRecht.token, "tools/call", { name: "sv_meldungen", arguments: { zeitraum: "2026" } });
    expect(abgelehnt.status).toBe(403);
    expect(await abgelehnt.text()).not.toContain("Aushilfe");
  });
});
