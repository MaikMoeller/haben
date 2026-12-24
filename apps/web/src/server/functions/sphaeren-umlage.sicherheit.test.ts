/*
 * Angriffstests zur Umlage des Sammelpostens (#3681), aus der unabhängigen Sicherheitsprüfung.
 *
 * Es laufen die echten Server Functions mit der echten Kette von TanStack Start (`__executeServer`: globale
 * Funktions-Middleware aus start.ts, authMiddleware/readMiddleware, Validator, Handler) und echten Sitzungen von Better
 * Auth (Einrichtung, Einladung, Cookie). Ersetzt ist nur, was sonst der Compiler von TanStack Start erledigt: Er übergibt
 * `handler` den Rumpf als zweites Argument. HTTP-Hülle (Seroval, CSRF, Auflösung der Funktions-ID) läuft hier nicht mit.
 */
import type postgres from "postgres";
import type { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookieOf } from "../sso-test-provider.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

type Kette = Record<"middleware" | "validator" | "handler", (...args: unknown[]) => unknown>;
vi.mock("@tanstack/react-start", async (original) => {
  const echt = await original<typeof import("@tanstack/react-start")>();
  const kompiliert = (kette: Kette): Kette => ({
    middleware: (m) => kompiliert(kette.middleware(m) as Kette),
    validator: (v) => kompiliert(kette.validator(v) as Kette),
    handler: (rumpf) =>
      kette.handler(async () => {
        throw new Error("Aufruf wie im Browser, nicht im Test");
      }, rumpf),
  });
  return { ...echt, createServerFn: (options: never) => kompiliert(echt.createServerFn(options) as unknown as Kette) };
});
const uhr = vi.hoisted(() => ({ heute: "2026-08-10" }));
vi.mock("../today.ts", () => ({ today: () => uhr.heute }));

type Antwort = { result?: unknown; error?: Error };
type ServerFn = { __executeServer: (options: { data?: unknown; context?: unknown; method: string }) => Promise<Antwort> };
type Bericht = { gruppen: unknown[]; buchungen: { id: string }[]; umlage?: { datum: string; kosten: { id: string }[]; ziele: { code: string }[] } | null };
const speicher = (name: string) => (globalThis as unknown as Record<symbol, AsyncLocalStorage<unknown>>)[Symbol.for(`tanstack-start:${name}`)]!;

describe.skipIf(!testDatabaseUrl)("Angriffe auf die Umlage des Sammelpostens (#3681)", () => {
  let sql: postgres.Sql;
  let fns: { bucheUmlageFn: ServerFn; reverseManualEntryFn: ServerFn; getSphaerenBericht: ServerFn };
  let handleAuth: typeof import("../auth.ts").handleAuth;
  let startOptions: unknown;
  let inhaber: { id: string; cookie: string };
  let kanzlei: { id: string; cookie: string };
  let adresse = 1;
  const datum = "2026-06-30";
  const passwort = "ein-langes-testpasswort";
  const ziele = [
    { code: "1", punkte: 7000 },
    { code: "3", punkte: 3000 },
  ];

  async function anfrage(fn: ServerFn, method: "GET" | "POST", kopf: Record<string, string>, data?: unknown, context?: unknown) {
    const request = new Request("http://localhost:3000/_serverFn/test", { method, headers: kopf });
    const event = { request, requestUrl: new URL(request.url), responseState: undefined as { status?: number } | undefined };
    const antwort = await speicher("event-storage").run(event, () =>
      speicher("start-storage-context").run({ request, startOptions, contextAfterGlobalMiddlewares: {}, handlerType: "serverFn" }, () =>
        fn.__executeServer({ data, context, method }),
      ),
    );
    return { ...antwort, status: event.responseState?.status ?? 200 };
  }
  const buchen = (cookie: string, data: unknown, context?: unknown) => anfrage(fns.bucheUmlageFn, "POST", { cookie }, data, context);
  const bericht = async (cookie: string, context?: unknown) => {
    const antwort = await anfrage(fns.getSphaerenBericht, "GET", { cookie }, { year: 2026, gruppe: "sammelposten", seite: 1 }, context);
    return { ...antwort, result: antwort.result as Bericht };
  };
  const konto = async (pfad: string, body: unknown, kopf: Record<string, string> = {}) => {
    const antwort = await handleAuth(
      new Request(`http://localhost:3000/api/auth${pfad}`, {
        method: "POST",
        headers: { origin: "http://localhost:3000", "x-forwarded-for": `127.0.2.${adresse++ % 250}`, "content-type": "application/json", ...kopf },
        body: JSON.stringify(body),
      }),
    );
    expect(antwort.status).toBe(200);
    return { id: ((await antwort.json()) as { user?: { id: string } }).user?.id ?? "", cookie: cookieOf(antwort.headers) };
  };

  async function zeile(cent = 20000, { tag = "2025-11-02", sachkonto = "4900", kost1 = "9" as string | null, text = "Verwaltungskosten" } = {}) {
    return sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date,description,source_type,source_id,kontenrahmen)
        values (${tag},${text},'document',gen_random_uuid(),'SKR03') returning id`;
      const [l] = await tx`insert into journal_lines (entry_id,account,debit,credit,kost1)
        values (${e!.id},${sachkonto},${Math.max(cent, 0)},${Math.max(-cent, 0)},${kost1}) returning id`;
      const [g] = await tx`insert into journal_lines (entry_id,account,debit,credit)
        values (${e!.id},'1600',${Math.max(-cent, 0)},${Math.max(cent, 0)}) returning id`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
      return { id: l!.id as string, gegen: g!.id as string };
    });
  }
  const umlagen = async () => (await sql<{ n: number }[]>`select count(*)::int n from journal_entries where source_type='manuell'`)[0]!.n;
  const salden = async (): Promise<Record<string, number>> =>
    Object.fromEntries(
      (
        await sql`select account || '/' || coalesce(kost1,'-') as k, sum(debit-credit)::bigint as s from journal_lines group by 1 having sum(debit-credit) <> 0 order by 1`
      ).map((r) => [r.k, Number(r.s)]),
    );

  beforeAll(async () => {
    sql = await setupTestDb();
    ({ handleAuth } = await import("../auth.ts"));
    const journal = await import("./journal.ts");
    const { getSphaerenBericht } = await import("./reports.ts");
    fns = { bucheUmlageFn: journal.bucheUmlageFn, reverseManualEntryFn: journal.reverseManualEntryFn, getSphaerenBericht } as unknown as typeof fns;
    // Lädt auch react-start/server mit seinem Speicher für die Anfrage
    startOptions = await (await import("../../start.ts")).startInstance.getOptions();
    await import("@tanstack/react-start/server");
    await leeren(sql)`truncate "user", audit_log, audit_chain cascade`;
    const { setupCode } = await import("../setup-code.ts");
    const { createInvitation, invitationInputSchema } = await import("../modules/zugang/index.ts");
    inhaber = await konto("/sign-up/email", { name: "Inhaber", email: "inhaber@example.de", password: passwort }, { "x-haben-setup-code": setupCode() });
    const { token } = await createInvitation(inhaber.id, invitationInputSchema.parse({ label: "Kanzlei" }));
    kanzlei = await konto("/sign-up/email", { name: "Kanzlei", email: "stb@example.de", password: passwort }, { "x-haben-einladung": token });
  }, 60_000);

  beforeEach(async () => {
    uhr.heute = "2026-08-10";
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, year_closings, mcp_calls, mcp_tokens, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, rechtsform, sphaeren, wirtschaftsjahr_beginn, datev_berater_nr, datev_mandant_nr)
      values (1, 'Test gGmbH', 'SKR03', 'gmbh', true, 7, '1001', '1')`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values
      ('kost1', '1', 'Ideell', 'ideell', 'test'), ('kost1', '3', 'Betrieb', 'zweckbetrieb', 'test'), ('kost1', '9', 'Sammelposten', 'sammelposten', 'test'),
      ('kost1', 'OHNE', 'Ohne Sphäre', null, 'test'), ('kost2', 'P1', 'Projekt', null, 'test')`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by, archived_at) values ('kost1', 'ALT', 'Alt', 'ideell', 'test', now())`;
  });

  afterAll(async () => {
    await sql?.end();
    await (await import("../db/index.ts")).closeDatabase();
  });

  describe("nur der Inhaber", () => {
    it("bucht mit der Sitzung des Inhabers und schreibt dessen Konto ins Protokoll, auch wenn der Aufruf ein anderes nennt", async () => {
      const { id } = await zeile();
      const fremd = { user: { id: "jemand-anders", role: "inhaber" }, actor: "jemand-anders" };
      expect(await buchen(inhaber.cookie, { ids: [id], datum, ziele, actor: "jemand-anders" }, fremd)).toMatchObject({ status: 200 });
      expect(await umlagen()).toBe(1);
      const akteure = await sql`select distinct actor from audit_log where table_name='journal_entries' and new_value->>'source_id' = ${id}`;
      expect(akteure.map((a) => a.actor)).toEqual([inhaber.id]);
    });

    it("lehnt ohne Sitzung und mit erfundenem Cookie mit 401 ab, auch mit untergeschobenem Inhaber im Kontext", async () => {
      const { id } = await zeile();
      for (const cookie of ["", "better-auth.session_token=erfunden.signatur"]) {
        for (const context of [undefined, { user: { id: inhaber.id, role: "inhaber" } }]) {
          const antwort = await buchen(cookie, { ids: [id], datum, ziele }, context);
          expect(antwort.error?.message).toContain("Nicht angemeldet");
          expect(antwort.status).toBe(401);
          expect((await bericht(cookie, context)).status).toBe(401);
        }
      }
      expect(await umlagen()).toBe(0);
    });

    it("lehnt die Steuerberatung mit 403 ab, auch mit untergeschobener Rolle im Kontext der Anfrage", async () => {
      const { id } = await zeile();
      for (const context of [undefined, { user: { id: inhaber.id, role: "inhaber" } }, JSON.parse('{"__proto__":{"user":{"role":"inhaber"}}}')]) {
        const antwort = await buchen(kanzlei.cookie, { ids: [id], datum, ziele }, context);
        expect(antwort.error?.message).toContain("Das darf nur der Inhaber");
        expect(antwort.status).toBe(403);
      }
      expect(await umlagen()).toBe(0);
    });

    it("prüft die Rolle vor der Eingabe: Die Steuerberatung erfährt nicht, ob Zeile oder Kostenstelle existiert", async () => {
      const { id } = await zeile();
      const meldungen = new Set<string | undefined>();
      for (const data of [{ ids: [id], datum, ziele }, { ids: [crypto.randomUUID()], datum, ziele }, { ids: "kaputt" }, undefined])
        meldungen.add((await buchen(kanzlei.cookie, data)).error?.message);
      expect(meldungen.size).toBe(1);
    });

    it("bietet der Steuerberatung im Bericht keine Umlage an, auch nicht mit untergeschobener Rolle; den Bericht liest sie", async () => {
      const { id } = await zeile();
      expect((await bericht(inhaber.cookie)).result.umlage).toMatchObject({ datum, kosten: [{ id }] });
      for (const context of [undefined, { user: { id: inhaber.id, role: "inhaber" } }]) {
        const antwort = await bericht(kanzlei.cookie, context);
        expect(antwort.status).toBe(200);
        expect(antwort.result.buchungen.map((b) => b.id)).toEqual([id]);
        expect(antwort.result).not.toHaveProperty("umlage");
      }
    });

    it("lässt die Steuerberatung eine gebuchte Umlage nicht stornieren", async () => {
      const { id } = await zeile();
      await buchen(inhaber.cookie, { ids: [id], datum, ziele });
      const [umlage] = await sql`select id from journal_entries where source_id=${id}`;
      expect((await anfrage(fns.reverseManualEntryFn, "POST", { cookie: kanzlei.cookie }, umlage!.id)).status).toBe(403);
      expect(await umlagen()).toBe(1);
    });

    it("wirkt sofort: Sperre und Abmeldung beenden das Recht einer laufenden Sitzung, eine höhere Rolle vergibt niemand nachträglich", async () => {
      const { id } = await zeile();
      const anmelden = () => konto("/sign-in/email", { email: "inhaber@example.de", password: passwort });
      const alt = await anmelden();
      const daten = { ids: [id], datum, ziele };
      await expect(sql`update "user" set role='inhaber' where id=${kanzlei.id}`).rejects.toThrow("Die Rolle eines Kontos lässt sich nicht ändern");
      await sql`update "user" set locked_at=now() where id=${inhaber.id}`;
      try {
        expect((await buchen(alt.cookie, daten)).status).toBe(401);
      } finally {
        await sql`update "user" set locked_at=null where id=${inhaber.id}`;
      }
      const neu = await anmelden();
      await konto("/sign-out", {}, { cookie: neu.cookie });
      expect((await buchen(neu.cookie, daten)).status).toBe(401);
      expect(await umlagen()).toBe(0);
    });

    it("lehnt die Buchung im Nur-Lesen-Rahmen ab, falls sie je an einer lesenden Funktion hinge", async () => {
      const { id } = await zeile();
      const [{ runReadOnly }, { bucheUmlage }] = await Promise.all([import("../db/actor.ts"), import("../modules/buchhaltung/index.ts")]);
      await expect(runReadOnly(() => bucheUmlage(kanzlei.id, { ids: [id], datum, ziele }, uhr.heute))).rejects.toThrow("nur Lesezugriff");
      expect(await umlagen()).toBe(0);
    });

    it("ist mit einem API-Token aller frei wählbaren Rechte nicht erreichbar: Server Function, REST-API und MCP", async () => {
      const { id } = await zeile();
      const daten = { ids: [id], datum, ziele };
      const [mcp, api] = await Promise.all([import("../modules/mcp/index.ts"), import("../modules/api/index.ts")]);
      await mcp.setMcpEnabled(inhaber.id, true);
      // Die übrigen gelten nur für Rechnungen einer externen Quelle
      const rechte = mcp.TOKEN_SCOPES.filter((recht) => !(mcp.QUELLEN_RECHTE as readonly string[]).includes(recht));
      const { token } = await mcp.createMcpToken({ name: "alle", days: 30, scopes: rechte }, new Date(), inhaber.id);
      const kopf = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
      expect((await anfrage(fns.bucheUmlageFn, "POST", kopf, daten)).status).toBe(401);
      expect((await anfrage(fns.getSphaerenBericht, "GET", kopf, { year: 2026, gruppe: "sammelposten", seite: 1 })).status).toBe(401);
      for (const pfad of ["/umlage", "/umlagen", "/sphaeren/umlage", "/buchungen", "/journal"]) {
        const antwort = await api.handleApiRequest(
          new Request(`http://localhost:3000/api/v1${pfad}`, { method: "POST", headers: kopf, body: JSON.stringify(daten) }),
        );
        expect(antwort.status, pfad).toBe(404);
      }
      const rpc = async (method: string, params: object) =>
        (
          await mcp.handleMcpRequest(
            new Request("http://localhost:3000/api/mcp", { method: "POST", headers: kopf, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
          )
        ).text();
      const liste = await rpc("tools/list", {});
      expect(liste).toContain('"tools"');
      expect(liste).not.toMatch(/umlage|umlegen/i);
      expect(await rpc("tools/call", { name: "bucheUmlage", arguments: daten })).toMatch(/error/i);
      expect(await umlagen()).toBe(0);
    });
  });

  describe("Eingabe", () => {
    const p = (...punkte: unknown[]) => punkte.map((wert, i) => ({ code: ["1", "3"][i], punkte: wert }));
    it.each<[string, Record<string, unknown>]>([
      ["negativer Anteil, Summe 100 %", { ziele: p(20000, -10000) }],
      ["negativer Anteil klein", { ziele: p(10001, -1) }],
      ["Anteil null", { ziele: p(10000, 0) }],
      ["Bruchteil eines Punkts", { ziele: p(9999.5, 0.5) }],
      ["NaN", { ziele: p(Number.NaN, 10000) }],
      ["unendlich", { ziele: p(Number.POSITIVE_INFINITY) }],
      ["Anteil als Text", { ziele: p("10000") }],
      ["Anteil als BigInt", { ziele: p(10000n) }],
      ["über 100 %", { ziele: p(10000, 10000) }],
      ["unter 100 %", { ziele: p(7000, 2999) }],
      ["dieselbe Kostenstelle doppelt", { ziele: [ziele[0], { code: "1", punkte: 3000 }] }],
      ["kein Ziel", { ziele: [] }],
      ["Ziel unbekannt", { ziele: [{ code: "gibtsnicht", punkte: 10000 }] }],
      ["Ziel archiviert", { ziele: [{ code: "ALT", punkte: 10000 }] }],
      ["Ziel ohne Sphäre", { ziele: [{ code: "OHNE", punkte: 10000 }] }],
      ["Ziel aus KOST2", { ziele: [{ code: "P1", punkte: 10000 }] }],
      ["Ziel Sammelposten", { ziele: [{ code: "9", punkte: 10000 }] }],
      ["Ziel mit Leerzeichen", { ziele: [{ code: "1 ", punkte: 10000 }] }],
      ["Ziel mit SQL", { ziele: [{ code: "1' or '1'='1", punkte: 10000 }] }],
      ["Ziel mit Nullbyte", { ziele: [{ code: "1\u0000", punkte: 10000 }] }],
      ["Ziel __proto__", { ziele: [{ code: "__proto__", punkte: 10000 }] }],
      ["Zeile unbekannt", { ids: ["00000000-0000-4000-8000-000000000000"] }],
      ["Zeile mit SQL", { ids: ["' or true --"] }],
      ["Zeilen als Objekt", { ids: { length: 1 } }],
      ["keine Zeile", { ids: [] }],
      ["Tag davor", { datum: "2026-06-29" }],
      ["heute statt Ende des Wirtschaftsjahrs", { datum: "2026-08-10" }],
      ["Tag in der Zukunft", { datum: "2027-06-30" }],
      ["Tag ferne Zukunft", { datum: "9999-12-31" }],
      ["Tag Jahr null", { datum: "0000-06-30" }],
      ["Tag ungültig", { datum: "2026-06-31" }],
      ["Tag mit Uhrzeit", { datum: "2026-06-30T00:00:00Z" }],
    ])("lehnt ab, ohne etwas zu buchen: %s", async (_name, aenderung) => {
      const { id } = await zeile();
      const vorher = await salden();
      const antwort = await buchen(inhaber.cookie, { ids: [id], datum, ziele, ...aenderung });
      expect(antwort.error).toBeInstanceOf(Error);
      expect(antwort.error!.message).not.toMatch(/select |insert |journal_|postgres/i);
      expect(await umlagen()).toBe(0);
      expect(await salden()).toEqual(vorher);
    });

    it("lehnt fremde Zeilen ab, auch zusammen mit einer erlaubten: Gegenkonto, Erlös, andere KOST1, anderes Jahr, Umlage selbst", async () => {
      const gut = await zeile();
      const verteilt = await zeile();
      await buchen(inhaber.cookie, { ids: [verteilt.id], datum, ziele });
      const umlageZeilen = await sql`select l.id from journal_lines l join journal_entries e on e.id=l.entry_id where e.source_id=${verteilt.id}`;
      const fremde = [
        gut.gegen,
        (await zeile(-20000, { sachkonto: "8400" })).id,
        (await zeile(20000, { sachkonto: "1200" })).id,
        (await zeile(20000, { kost1: "1" })).id,
        (await zeile(20000, { kost1: "OHNE" })).id,
        (await zeile(20000, { kost1: null })).id,
        (await zeile(20000, { tag: "2025-06-30" })).id,
        (await zeile(20000, { tag: "2026-07-01" })).id,
        verteilt.id,
        ...umlageZeilen.map((z) => z.id as string),
      ];
      const vorher = await salden();
      for (const id of fremde) {
        expect((await buchen(inhaber.cookie, { ids: [id], datum, ziele })).error?.message, id).toMatch(/nicht mehr verfügbar/);
        expect((await buchen(inhaber.cookie, { ids: [gut.id, id], datum, ziele })).error?.message, id).toMatch(/nicht mehr verfügbar/);
      }
      expect(await umlagen()).toBe(1);
      expect(await salden()).toEqual(vorher);
    });

    it("zählt dieselbe Zeile in anderer Schreibweise nicht doppelt und begrenzt die Listen", async () => {
      const { id } = await zeile();
      for (const daten of [
        { ids: [id, id.toUpperCase()] },
        { ids: Array.from({ length: 51 }, () => crypto.randomUUID()) },
        { ziele: Array.from({ length: 101 }, (_, i) => ({ code: `Z${i}`, punkte: 99 })) },
        { ziele: [{ code: "x".repeat(37), punkte: 10000 }] },
      ])
        expect((await buchen(inhaber.cookie, { ids: [id], datum, ziele, ...daten })).error).toBeInstanceOf(Error);
      expect(await umlagen()).toBe(0);
    });

    it("übernimmt Betrag, Konto, KOST2 und Text aus dem Journal, nicht aus der Anfrage", async () => {
      const { id } = await zeile();
      const extra = { betrag: 1, konto: "1200", sachkonto: "1200", kost2: "P1", text: "Gefälscht", sourceId: crypto.randomUUID(), lines: [] };
      const antwort = await buchen(inhaber.cookie, { ids: [id], datum, ziele: ziele.map((z) => ({ ...z, ...extra })), ...extra });
      expect(antwort.error).toBeUndefined();
      expect(await salden()).toEqual({ "1600/-": -20000, "4900/1": 14000, "4900/3": 6000 });
      expect((await sql`select distinct kost2 from journal_lines`).map((r) => r.kost2)).toEqual([null]);
      const [umlage] = await sql`select description, source_id from journal_entries where source_type='manuell'`;
      expect(umlage).toMatchObject({ description: "Umlage Sammelposten · Verwaltungskosten", source_id: id });
    });

    it.each([1, 3, -1, -20001, 99_999_999_999_99])("verliert und erfindet bei %d Cent auf 100 Ziele keinen Cent", async (cent) => {
      await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) select 'kost1', 'Z' || n, 'Ziel', 'ideell', 'test' from generate_series(1, 100) n`;
      const { id } = await zeile(cent);
      const viele = Array.from({ length: 100 }, (_, i) => ({ code: `Z${i + 1}`, punkte: i === 0 ? 10000 - 99 * 101 : 101 }));
      expect((await buchen(inhaber.cookie, { ids: [id], datum, ziele: viele })).error).toBeUndefined();
      const nachher = await salden();
      expect(nachher["4900/9"]).toBeUndefined();
      const verteilt = Object.entries(nachher).filter(([k]) => k.startsWith("4900/"));
      expect(verteilt.reduce((s, [, betrag]) => s + betrag, 0)).toBe(cent);
      expect(verteilt.every(([, betrag]) => Math.sign(betrag) === Math.sign(cent))).toBe(true);
    });

    it("nimmt für ein abgeschlossenes Wirtschaftsjahr keine Umlage an und bietet keine an", async () => {
      const { id } = await zeile();
      await sql`insert into year_closings (year) values (2025), (2026)`;
      expect((await bericht(inhaber.cookie)).result.umlage).toBeNull();
      expect((await buchen(inhaber.cookie, { ids: [id], datum, ziele })).error?.message).toMatch(/nicht mehr verfügbar/);
      expect(await umlagen()).toBe(0);
    });

    it("bucht nicht in ein Wirtschaftsjahr, dessen Abschluss gleichzeitig festgeschrieben wird", async () => {
      const { id } = await zeile();
      let abschliessen!: () => void;
      const warten = new Promise<void>((r) => (abschliessen = r));
      let gesperrt!: () => void;
      const steht = new Promise<void>((r) => (gesperrt = r));
      // Der Abschluss steht in einer offenen Transaktion, für die Umlage also noch unsichtbar
      const abschluss = sql.begin(async (tx) => {
        await tx`insert into year_closings (year) values (2025), (2026)`;
        gesperrt();
        await warten;
      });
      await steht;
      const umlage = buchen(inhaber.cookie, { ids: [id], datum, ziele });
      await new Promise((r) => setTimeout(r, 500));
      abschliessen();
      await abschluss;
      expect((await umlage).error?.message).toMatch(/abgeschlossen/);
      expect(await umlagen()).toBe(0);
    });

    it("lässt präparierten Text des Ursprungsbelegs im DATEV-Export keine Zeile und kein Feld einschleusen", async () => {
      const text = `=HYPERLINK("http://x");"1";"S"\r\n999,00;"S";"EUR"`;
      const { id } = await zeile(20000, { text });
      const { datevExport } = await import("../modules/auswertungen/index.ts");
      const zeilen = async () =>
        new TextDecoder("windows-1252")
          .decode((await datevExport(2026, new Date("2026-08-10T10:00:00Z"))).bytes)
          .trimEnd()
          .split("\r\n")
          .slice(2);
      const vorher = await zeilen();
      expect((await buchen(inhaber.cookie, { ids: [id], datum, ziele })).error).toBeUndefined();
      const nachher = await zeilen();
      expect(nachher).toHaveLength(vorher.length + 3);
      // Felder außerhalb von Anführungszeichen zählen: in jeder Zeile gleich viele
      const felder = (z: string) => z.replace(/"(?:[^"]|"")*"/g, "x").split(";").length;
      expect(new Set(nachher.map(felder)).size).toBe(1);
    });
  });

  describe("Gleichzeitigkeit", () => {
    it("bucht dieselbe Umlage bei sechs gleichzeitigen Anfragen genau einmal", async () => {
      const { id } = await zeile();
      const antworten = await Promise.all(Array.from({ length: 6 }, () => buchen(inhaber.cookie, { ids: [id], datum, ziele })));
      expect(antworten.filter((a) => !a.error)).toHaveLength(1);
      expect(await salden()).toEqual({ "1600/-": -20000, "4900/1": 14000, "4900/3": 6000 });
    });

    it("verteilt bei überlappender Auswahl in umgekehrter Reihenfolge jede Zeile höchstens einmal, ohne Deadlock", async () => {
      const [a, b, c] = [(await zeile()).id, (await zeile()).id, (await zeile()).id];
      const antworten = await Promise.all(
        [
          [a, b],
          [b, a],
          [b, c],
          [c, b],
          [c, a],
        ].map((ids) => buchen(inhaber.cookie, { ids, datum, ziele })),
      );
      expect(antworten.filter((x) => !x.error)).toHaveLength(1);
      for (const x of antworten.filter((y) => y.error)) expect(x.error!.message).toMatch(/nicht mehr verfügbar/);
      expect(Math.max(...(await sql`select count(*)::int n from journal_entries where source_type='manuell' group by source_id`).map((r) => r.n))).toBe(1);
    });

    it("erlaubt nach gleichzeitigem Storno und erneuter Umlage höchstens eine wirksame Umlage", async () => {
      const { id } = await zeile();
      await buchen(inhaber.cookie, { ids: [id], datum, ziele });
      const [umlage] = await sql`select id from journal_entries where source_id=${id}`;
      const stornieren = () => anfrage(fns.reverseManualEntryFn, "POST", { cookie: inhaber.cookie }, umlage!.id);
      const nochmal = () => buchen(inhaber.cookie, { ids: [id], datum, ziele });
      await Promise.all([stornieren(), nochmal(), stornieren(), nochmal(), nochmal()]);
      const [wirksam] = await sql`select count(*)::int n from journal_entries e where source_id=${id} and reverses_id is null
        and not exists (select 1 from journal_entries s where s.reverses_id=e.id)`;
      expect(wirksam!.n).toBeLessThanOrEqual(1);
      expect((await sql`select id from journal_entries where reverses_id=${umlage!.id}`).length).toBe(1);
      const nachher = await salden();
      expect((nachher["4900/1"] ?? 0) + (nachher["4900/3"] ?? 0) + (nachher["4900/9"] ?? 0)).toBe(20000);
      expect([20000, 0]).toContain(nachher["4900/9"] ?? 0);
    });
  });
});
