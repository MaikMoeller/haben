import type { ElsterClient } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";
import { GGF, MINIJOB, nurErlaubtes, ZWEITER_GGF } from "./test-lohn.ts";

/*
 * Werkzeug lohn (#1517): Stand je Mitarbeiter wie auf der Seite Personal › Lohn, Lohnsteuer-Anmeldung und offene
 * Verbindlichkeiten der Firma. Kern ist, was nicht herausgeht: Beträge und Angaben zu einer Person. Alle Daten sind erfunden.
 */

const HEUTE = "2026-12-23";
const ZAHLEN = ["personalnummer", "gesamtbetrag", "summe", "total", "limit", "offset"];

interface Anmeldung {
  zeitraum: string;
  bezeichnung: string;
  enthaeltLohnDesMonats: boolean;
  frist: string;
  status: string;
  ueberfaellig: boolean;
  gesamtbetrag: number | null;
  hinweiseAufDerSeite: boolean;
  link: string;
}
interface Antwort {
  zahltag: string | null;
  total: number;
  mitarbeiter: { personalnummer: number; name: string; status: string }[];
  lohnsteuerAnmeldungen: Anmeldung[];
  offeneLohnverbindlichkeiten: { datum: string; summe: number };
  link: string;
}

describe.skipIf(!testDatabaseUrl)("MCP: Lohn (Postgres, #1517)", () => {
  let sql: postgres.Sql;
  let mcp: typeof import("./index.ts");
  let server: typeof import("./server.ts");
  let tools: typeof import("./tools.ts");
  let modul: typeof import("../lohn/index.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    mcp = await import("./index.ts");
    server = await import("./server.ts");
    tools = await import("./tools.ts");
    modul = await import("../lohn/index.ts");
    const crypto = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${crypto.encrypt(Buffer.from("pfx"))})`;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    server.resetRateLimitForTests();
    await firma("BY");
  });

  async function firma(bundesland: "BY" | "HB", kontenrahmen: "SKR03" | "SKR04" = "SKR04") {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, lsta_submissions, lsta_turnus, sv_portal_filings, journal_lines, journal_entries, year_closings,
      payslip_cancellations, payslips, payroll_runs, employees, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht Software GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com',
              ${bundesland === "BY" ? "198/113/10010" : "60/145/12345"}, ${bundesland}, ${kontenrahmen}, 'soll', 'gmbh')`;
  }

  const lohn = async (monat: string, args: Record<string, unknown> = {}, today = HEUTE) => {
    const werkzeug = tools.MCP_TOOLS.find((t) => t.name === "lohn")!;
    return JSON.parse(JSON.stringify(await werkzeug.run({ monat, limit: 50, offset: 0, ...args } as never, { today }))) as Antwort;
  };
  const staende = async (monat = "2026-10") => Object.fromEntries((await lohn(monat)).mitarbeiter.map((m) => [m.name, m.status]));

  const entwuerfe = (year = 2026, month = 10, zahltag = "2026-10-28") => modul.abrechnen(actor, { year, month, zahltag });
  async function festschreiben(vorname?: string) {
    const offene = await sql<
      { id: string }[]
    >`select id from payslips where locked_at is null and mitarbeiter->>'vorname' = coalesce(${vorname ?? null}, mitarbeiter->>'vorname')`;
    for (const { id } of offene) await modul.festschreiben(actor, { id }, "2026-10-28");
  }
  /** Kein simulierter Client, damit die Echtübermittlung durchgeht, wie in lohn/anmeldung.test.ts */
  function echterClient(): ElsterClient {
    const eric = new EricGeprueftClient();
    return { validate: (xml) => eric.validate(xml), send: (...args) => eric.send(...args), fetchPostfach: (...args) => eric.fetchPostfach(...args) };
  }
  const cent = (euro: number | null) => (euro === null ? null : Math.round(euro * 100));

  it("nennt je Mitarbeiter genau Personalnummer, Name und Stand, dazu die Werte der Firma", async () => {
    for (const e of [GGF, ZWEITER_GGF, MINIJOB]) await modul.saveEmployee(actor, null, e);
    await entwuerfe();
    await festschreiben("Erika");
    const [erika] = await sql`select lohnsteuer + soli + kirchensteuer as steuern from payslips where locked_at is not null`;
    const [verbindlichkeit] = await sql`select sum(credit - debit) as offen from journal_lines where account in ('3720', '3730', '3740')`;
    expect(await lohn("2026-10")).toEqual({
      monat: "2026-10",
      bezeichnung: "Oktober 2026",
      zahltag: "2026-10-28",
      total: 3,
      limit: 50,
      offset: 0,
      mitarbeiter: [
        { personalnummer: 1, name: "Erika Muster", status: "gebucht" },
        { personalnummer: 2, name: "Max Beispiel", status: "entwurf" },
        { personalnummer: 3, name: "Mia Aushilfe", status: "entwurf" },
      ],
      lohnsteuerAnmeldungen: [
        {
          zeitraum: "2026-10",
          bezeichnung: "Oktober 2026",
          enthaeltLohnDesMonats: true,
          frist: "2026-11-10",
          status: "nicht_uebermittelt",
          ueberfaellig: true,
          gesamtbetrag: Number(erika!.steuern) / 100,
          hinweiseAufDerSeite: true,
          link: "http://localhost:3000/lohn/anmeldung/2026-10",
        },
      ],
      offeneLohnverbindlichkeiten: { datum: HEUTE, summe: Number(verbindlichkeit!.offen) / 100 },
      link: "http://localhost:3000/lohn?jahr=2026&monat=10",
    });
  });

  it("Datenschutz: keine Angabe und kein Betrag zu einer Person, in keinem Stand der Abrechnung", async () => {
    for (const e of [GGF, ZWEITER_GGF, MINIJOB]) await modul.saveEmployee(actor, null, e);
    const pruefen = async () => nurErlaubtes(sql, JSON.stringify(await lohn("2026-10")), ZAHLEN, ["Grund mit Diagnose"]);
    await pruefen();
    await entwuerfe();
    await pruefen();
    await festschreiben();
    await pruefen();
    const [p] = await sql<{ id: string }[]>`select id from payslips where mitarbeiter->>'vorname' = 'Max'`;
    await modul.stornieren(actor, { id: p!.id, grund: "Grund mit Diagnose" }, "2026-11-03");
    await pruefen();
  });

  it("Datenschutz: Texte aus der Lohnrechnung und Hinweise der Anmeldung bleiben auf der Seite", async () => {
    // Bremen sieht für alt-katholische Kirchensteuer keine Kennzahl vor: Der Hinweis der Seite nennt das Merkmal
    await firma("HB");
    await modul.saveEmployee(actor, null, { ...GGF, konfession: "ak" });
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    // Die Rechnung lehnt ihn mit einer Meldung zur Statusfeststellung ab
    await modul.saveEmployee(actor, null, { ...ZWEITER_GGF, vorname: "Paul", statusfeststellung: "versicherungspflichtig" });
    await entwuerfe();
    await festschreiben();
    const seite = await modul.lstaOverview({ year: 2026, zeitraum: 10 }, HEUTE);
    expect(seite.issues.map((i) => i.text).join(" ")).toMatch(/Alt-katholische Kirchensteuer/);

    const a = await lohn("2026-10");
    expect(a.lohnsteuerAnmeldungen[0]).toMatchObject({ gesamtbetrag: null, hinweiseAufDerSeite: true, status: "nicht_uebermittelt" });
    expect(a.mitarbeiter.at(-1)).toEqual({ personalnummer: 3, name: "Paul Beispiel", status: "nicht_abrechenbar" });
    expect(JSON.stringify(a)).not.toMatch(/statusfeststellung|versicherungspflicht/i);
    await nurErlaubtes(sql, JSON.stringify(a), ZAHLEN);
  });

  it("Stand der Abrechnung in jedem Schritt wie auf der Seite", async () => {
    await modul.saveEmployee(actor, null, GGF);
    // Eintritt mitten im Monat: Haben rechnet keinen Teilmonat
    await modul.saveEmployee(actor, null, { ...MINIJOB, eintritt: "2026-10-15" });
    expect(await staende()).toEqual({ "Erika Muster": "offen", "Mia Aushilfe": "nicht_abrechenbar" });
    expect(await staende("2026-09")).toEqual({ "Erika Muster": "offen" });

    await entwuerfe();
    expect(await staende()).toMatchObject({ "Erika Muster": "entwurf" });
    await festschreiben();
    expect(await staende()).toMatchObject({ "Erika Muster": "gebucht" });

    // Vor der Lohnbuchung festgeschrieben: ohne Buchung, bis der Nutzer nachbucht
    await leeren(sql)`truncate journal_lines, journal_entries cascade`;
    expect(await staende()).toMatchObject({ "Erika Muster": "festgeschrieben" });
    const [p] = await sql<{ id: string }[]>`select id from payslips`;
    await modul.nachbuchen(actor, p!.id);

    const { entwurf } = await modul.stornieren(actor, { id: p!.id }, "2026-11-03");
    expect(await staende()).toMatchObject({ "Erika Muster": "entwurf" });
    await modul.entwurfLoeschen(actor, entwurf!);
    expect(await staende()).toMatchObject({ "Erika Muster": "storniert" });
  });

  it("wer nicht in Haben abgerechnet wird, ist extern, auch mit altem Entwurf", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await entwuerfe();
    // Altbestand der Stufe C, den die Oberfläche nicht mehr anlegt
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update employees set art = 'beschaeftigt'`;
      await tx`update payslips set stufe = 'C', mitarbeiter = jsonb_set(mitarbeiter, '{lohn,art}', '"beschaeftigt"')`;
    });
    expect(await staende()).toEqual({ "Erika Muster": "extern" });
  });

  it("Zahltag im Folgemonat: die Anmeldung des Monats und die mit seinem Lohn", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await entwuerfe(2026, 10, "2026-11-05");
    await festschreiben();
    const { lohnsteuerAnmeldungen } = await lohn("2026-10");
    expect(lohnsteuerAnmeldungen.map((a) => [a.zeitraum, a.enthaeltLohnDesMonats, a.status, a.ueberfaellig])).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", true, "nicht_uebermittelt", true],
    ]);
    const seite = await modul.lstaOverview({ year: 2026, zeitraum: 11 }, HEUTE);
    expect(cent(lohnsteuerAnmeldungen[1]!.gesamtbetrag)).toBe(seite.kennzahlen!.kz83);
    expect(lohnsteuerAnmeldungen[1]!.frist).toBe(seite.frist);
  });

  it("vierteljährliche Anmeldung: ein Zeitraum für Monat und Zahltag, der Betrag für das ganze Quartal", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await modul.saveLstaTurnus(actor, { year: 2026, turnus: "vierteljaehrlich" });
    await entwuerfe(2026, 10, "2026-11-05");
    await entwuerfe(2026, 11, "2026-11-28");
    await festschreiben();
    const { lohnsteuerAnmeldungen } = await lohn("2026-10");
    expect(lohnsteuerAnmeldungen).toMatchObject([{ zeitraum: "2026-Q4", bezeichnung: "4. Quartal 2026", enthaeltLohnDesMonats: true, ueberfaellig: false }]);
    expect(cent(lohnsteuerAnmeldungen[0]!.gesamtbetrag)).toBe((await modul.lstaOverview({ year: 2026, zeitraum: 44 }, HEUTE)).kennzahlen!.kz83);
  });

  it("Hinweise auf der Seite nur, wenn es etwas zu klären gibt; ein laufender Zeitraum ist keiner, am Tag der Frist ist nichts überfällig", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await entwuerfe();
    await festschreiben("Erika");
    const anmeldung = async (today: string) => (await lohn("2026-10", {}, today)).lohnsteuerAnmeldungen[0]!;
    // Max ist noch Entwurf und fehlt in der Anmeldung
    expect(await anmeldung(HEUTE)).toMatchObject({ hinweiseAufDerSeite: true });
    await festschreiben();
    expect(await anmeldung(HEUTE)).toMatchObject({ hinweiseAufDerSeite: false });
    expect(await anmeldung("2026-10-29")).toMatchObject({ hinweiseAufDerSeite: false, ueberfaellig: false });
    expect(await anmeldung("2026-11-10")).toMatchObject({ frist: "2026-11-10", ueberfaellig: false });
    expect(await anmeldung("2026-11-11")).toMatchObject({ ueberfaellig: true });
  });

  it("Zahltag im Folgejahr: jedes Jahr mit seinem Anmeldungszeitraum", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await modul.saveLstaTurnus(actor, { year: 2026, turnus: "jaehrlich" });
    await entwuerfe(2026, 12, "2027-01-05");
    await festschreiben();
    expect((await lohn("2026-12")).lohnsteuerAnmeldungen.map((a) => [a.zeitraum, a.enthaeltLohnDesMonats])).toEqual([
      ["2026", false],
      ["2027-01", true],
    ]);
  });

  it("die Anmeldungen hängen nicht davon ab, welche Mitarbeiter auf der Seite stehen", async () => {
    await modul.saveEmployee(actor, null, { ...GGF, eintritt: "2026-10-15" });
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await entwuerfe(2026, 10, "2026-11-05");
    // Auf der ersten Seite steht nur, wer keine Abrechnung hat
    const erste = await lohn("2026-10", { limit: 1 });
    expect(erste.mitarbeiter).toMatchObject([{ name: "Erika Muster", status: "nicht_abrechenbar" }]);
    expect(erste.lohnsteuerAnmeldungen.map((a) => a.zeitraum)).toEqual(["2026-10", "2026-11"]);
  });

  it("der Gesamtbetrag gehört auch neben Minijobs einer Person, wenn nur sie Lohnsteuer zahlt", async () => {
    // Die Pauschsteuer im Minijob geht an die Minijob-Zentrale, nicht in die Anmeldung (§ 40a Abs. 6 EStG)
    for (const e of [GGF, MINIJOB, { ...MINIJOB, vorname: "Nora" }]) await modul.saveEmployee(actor, null, e);
    await entwuerfe();
    await festschreiben();
    const [erika] = await sql`select lohnsteuer + soli + kirchensteuer as steuern from payslips where mitarbeiter->>'vorname' = 'Erika'`;
    const { total, lohnsteuerAnmeldungen } = await lohn("2026-10");
    expect(total).toBe(3);
    expect(cent(lohnsteuerAnmeldungen[0]!.gesamtbetrag)).toBe(Number(erika!.steuern));
  });

  async function uebermitteln(year: number, zeitraum: number, today: string) {
    const r = await modul.submitLsta(actor, echterClient(), { kind: "send", zeitraum: { year, zeitraum }, pin: "1234", herstellerId: "12345", today });
    expect(r.ok, r.message).toBe(true);
  }
  /** Storniert die festgeschriebene Abrechnung und löscht den Entwurf, den Haben dabei anlegt */
  async function stornierenOhneNeue(heute: string) {
    const [p] = await sql<{ id: string }[]>`select p.id from payslips p left join payslip_cancellations c on c.payslip_id = p.id
      where p.locked_at is not null and c.id is null`;
    const { entwurf } = await modul.stornieren(actor, { id: p!.id }, heute);
    await modul.entwurfLoeschen(actor, entwurf!);
  }
  const zeitraeume = async (monat: string, today = HEUTE) =>
    (await lohn(monat, {}, today)).lohnsteuerAnmeldungen.map((a) => [a.zeitraum, a.enthaeltLohnDesMonats, a.status, a.ueberfaellig]);

  it("Zahltag im Folgemonat, übermittelt und dann storniert: die Anmeldung des Folgemonats braucht eine Berichtigung", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await entwuerfe(2026, 10, "2026-11-05");
    await festschreiben();
    await uebermitteln(2026, 11, "2026-12-03");
    await stornierenOhneNeue("2026-12-04");
    expect(await zeitraeume("2026-10")).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", false, "berichtigung_noetig", true],
    ]);
  });

  it("Storno und neue Abrechnung: mit demselben Zahltag ein Zeitraum, mit einem anderen beide", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await entwuerfe(2026, 10, "2026-11-05");
    await festschreiben();
    await uebermitteln(2026, 11, "2026-12-03");
    const [p] = await sql<{ id: string }[]>`select id from payslips`;
    await modul.stornieren(actor, { id: p!.id }, "2026-12-04");
    expect(await zeitraeume("2026-10")).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", true, "berichtigung_noetig", true],
    ]);
    // Der neue Entwurf wandert in den Dezember, die Berichtigung für November bleibt
    await entwuerfe(2026, 10, "2026-12-15");
    expect(await zeitraeume("2026-10")).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", false, "berichtigung_noetig", true],
      ["2026-12", true, "ohne_abrechnung", false],
    ]);
  });

  it("mehrere Stornos: jeder festgeschriebene Zahltag zählt, der eines gelöschten Entwurfs nicht", async () => {
    await modul.saveEmployee(actor, null, GGF);
    for (const zahltag of ["2026-10-28", "2026-11-05", "2026-12-15"]) {
      await entwuerfe(2026, 10, zahltag);
      if (zahltag === "2026-12-15") break;
      await festschreiben();
      await stornierenOhneNeue("2026-12-04");
    }
    const [entwurf] = await sql<{ id: string }[]>`select id from payslips where locked_at is null`;
    await modul.entwurfLoeschen(actor, entwurf!.id);
    expect(await zeitraeume("2026-10")).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", false, "ohne_abrechnung", false],
    ]);
  });

  it("zwei Stornos in verschiedenen Folgemonaten: beide Zeiträume stehen da, die Berichtigung auch hinter dem späteren Storno", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await entwuerfe(2026, 10, "2026-11-05");
    await festschreiben();
    await uebermitteln(2026, 11, "2026-12-03");
    await stornierenOhneNeue("2026-12-04");
    await entwuerfe(2026, 10, "2026-12-15");
    await festschreiben();
    await stornierenOhneNeue("2026-12-16");
    expect(await zeitraeume("2026-10")).toEqual([
      ["2026-10", false, "ohne_abrechnung", false],
      ["2026-11", false, "berichtigung_noetig", true],
      ["2026-12", false, "ohne_abrechnung", false],
    ]);
  });

  it("Storno über den Jahreswechsel: die Berichtigung steht im Anmeldungszeitraum des neuen Jahres", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveLstaTurnus(actor, { year: 2026, turnus: "jaehrlich" });
    await entwuerfe(2026, 12, "2027-01-05");
    await festschreiben();
    await uebermitteln(2027, 1, "2027-02-03");
    await stornierenOhneNeue("2027-02-04");
    expect(await zeitraeume("2026-12", "2027-02-20")).toEqual([
      ["2026", false, "ohne_abrechnung", false],
      ["2027-01", false, "berichtigung_noetig", true],
    ]);
  });

  it("nach der Übermittlung erledigt, nach einem Storno eine Berichtigung nötig", async () => {
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, ZWEITER_GGF);
    await entwuerfe();
    await festschreiben();
    await uebermitteln(2026, 10, "2026-11-05");
    expect((await lohn("2026-10")).lohnsteuerAnmeldungen).toMatchObject([{ status: "uebermittelt", ueberfaellig: false }]);
    const [p] = await sql<{ id: string }[]>`select id from payslips where mitarbeiter->>'vorname' = 'Max'`;
    await modul.stornieren(actor, { id: p!.id }, "2026-11-20");
    expect((await lohn("2026-10")).lohnsteuerAnmeldungen).toMatchObject([{ status: "berichtigung_noetig", ueberfaellig: true }]);
  });

  it.each([
    ["SKR03", ["1740", "1741", "1742"]],
    ["SKR04", ["3720", "3730", "3740"]],
  ] as const)("offene Lohnverbindlichkeiten: Summe der drei Konten über alle Monate, wie in der Liquiditätsvorschau (%s)", async (rahmen, konten) => {
    await firma("BY", rahmen);
    await modul.saveEmployee(actor, null, GGF);
    await modul.saveEmployee(actor, null, { ...MINIJOB, eintritt: "2026-01-01" });
    await entwuerfe(2026, 9, "2026-09-28");
    await entwuerfe();
    await festschreiben();
    const { summe } = (await lohn("2026-10")).offeneLohnverbindlichkeiten;
    const [journal] = await sql`select sum(credit - debit)::int as offen from journal_lines where account = any(${[...konten]})`;
    expect(cent(summe)).toBe(journal!.offen);
    const v = await modul.lohnVorschau(HEUTE, HEUTE);
    expect(cent(summe)).toBe(v.saldo + v.saldoLohnsteuer + v.saldoSozialversicherung);
    // Gilt für heute, nicht für den gefragten Monat
    expect((await lohn("2026-02")).offeneLohnverbindlichkeiten.summe).toBe(summe);
  });

  it("ohne Mitarbeiter: leere Liste, nichts offen, nichts überfällig", async () => {
    expect(await lohn("2026-10")).toMatchObject({
      zahltag: null,
      total: 0,
      mitarbeiter: [],
      lohnsteuerAnmeldungen: [{ zeitraum: "2026-10", status: "ohne_abrechnung", ueberfaellig: false, gesamtbetrag: 0 }],
      offeneLohnverbindlichkeiten: { summe: 0 },
    });
  });

  it("über den Endpunkt: nur mit haben:lesen, nur lesend, ungültige Eingaben mit Meldung und ohne Angaben zur Person", async () => {
    for (const e of [GGF, ZWEITER_GGF, MINIJOB]) await modul.saveEmployee(actor, null, e);
    await entwuerfe();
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
    expect(liste.result.tools.find((t) => t.name === "lohn")).toMatchObject({ annotations: { readOnlyHint: true } });

    const aufruf = async (args: Record<string, unknown>) =>
      ((await (await rpc(token, "tools/call", { name: "lohn", arguments: args })).json()) as { result: { isError?: boolean; content: { text: string }[] } })
        .result;
    const ok = await aufruf({ monat: "2026-10" });
    expect(ok.isError).toBeFalsy();
    await nurErlaubtes(sql, ok.content[0]!.text, ZAHLEN);
    for (const args of [
      {},
      { monat: "2026" },
      { monat: "2026-13" },
      { monat: "1999-12" },
      { monat: "2101-01" },
      { monat: "2026-10", limit: 201 },
      { monat: "2026-10", offset: -1 },
    ]) {
      const r = await aufruf(args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.content[0]!.text).toMatch(/Input validation error/);
      expect(r.content[0]!.text).not.toMatch(/Erika|Muster/);
    }

    const ohneRecht = await mcp.createMcpToken({ name: "Automation", days: 30, scopes: ["kontakte:lesen", "belege:lesen"] }, new Date(), actor);
    const abgelehnt = await rpc(ohneRecht.token, "tools/call", { name: "lohn", arguments: { monat: "2026-10" } });
    expect(abgelehnt.status).toBe(403);
    expect(await abgelehnt.text()).not.toContain("Muster");
  });
});
