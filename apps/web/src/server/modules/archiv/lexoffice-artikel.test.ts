import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Artikel aus Lexware Office (GET /v1/articles) im Abruf (#1910): Anlage wie beim CSV-Import, Verknüpfung über die ID aus
 * Lexware, kein zweiter Artikel und kein Überschreiben bei einem neuen Abruf. Erfundene Artikel in der Form der Public API.
 */

function article(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Probeartikel ${id}`,
    description: "",
    type: "SERVICE",
    articleNumber: `P-${id}`,
    note: "",
    unitName: "Stück",
    archived: false,
    price: { netPrice: 80, grossPrice: 95.2, leadingPrice: "NET", taxRate: 19 },
    ...over,
  };
}

const ARTICLES = [
  article("11"),
  article("12", { archived: true, unitName: "Tag" }),
  article("13", { unitName: "Palette" }),
  article("14", { articleNumber: "ALT-7", title: "Anderer Name in Lexware" }),
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const page = (content: unknown[]) => json({ content, first: true, last: true, totalPages: 1, number: 0 });

function fakeFetch(options: { articlesStatus?: number; articles?: unknown[] } = {}) {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const path = new URL(String(input)).pathname.replace(/^\/v1/, "");
    if (path === "/profile") return json({ organizationId: "org-1", companyName: "Muster" });
    if (path === "/articles") return options.articlesStatus ? json({ message: "kaputt" }, options.articlesStatus) : page(options.articles ?? ARTICLES);
    if (path === "/posting-categories") return json([]);
    return page([]);
  };
}

describe.skipIf(!testDatabaseUrl)("Artikel aus Lexware Office (Postgres)", { timeout: 30_000 }, () => {
  let lexoffice: typeof import("./lexoffice.ts");
  let importPkg: typeof import("@haben/import");
  let sql: postgres.Sql;
  const actor = "test-user";

  async function run(options: { articlesStatus?: number; articles?: unknown[] } = {}) {
    lexoffice.setLexofficeClientFactory((o) => new importPkg.LexofficeClient({ ...o, fetch: fakeFetch(options), minIntervalMs: 0, maxRetries: 0 }));
    await lexoffice.startImport(actor, { wait: true });
    return (await lexoffice.latestImport())!;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = await import("./lexoffice.ts");
    importPkg = await import("@haben/import");
    await sql`insert into articles (number, description, unit, unit_price, tax_rate) values ('ALT-7', 'Von Hand', 'Std.', 100, 1900)`;
    lexoffice.setLexofficeClientFactory((o) => new importPkg.LexofficeClient({ ...o, fetch: fakeFetch(), minIntervalMs: 0 }));
    await lexoffice.saveApiKey(actor, "0123456789abcdef0123456789abcdef");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("die Zahl der Artikel steht von Anfang an im Fortschritt, nicht erst wenn die Artikel dran sind", async () => {
    const result = await run({ articles: [] });
    expect(result.progress?.lexofficeArticles).toEqual({ imported: 0, linked: 0, known: 0 });
  });

  it("ein Fehler bei den Artikeln hält den Abruf nicht auf und steht bei den offenen Punkten", async () => {
    const result = await run({ articlesStatus: 500 });
    expect(result.status).toBe("fertig");
    expect(result.progress?.failed).toEqual([expect.objectContaining({ number: "Artikel" })]);
  });

  it("„Abbrechen“ hält auch beim Speichern an, das die API nicht mehr aufruft", async () => {
    const { importLexofficeArticles } = await import("./lexoffice-artikel.ts");
    const abort = new AbortController();
    const client = {
      async *articles() {
        yield article("99");
        abort.abort();
      },
    } as unknown as import("@haben/import").LexofficeSource;
    await expect(importLexofficeArticles(actor, client, { failed: [] } as never, abort.signal)).rejects.toThrow(/abort/i);
    expect(await sql`select 1 from articles where lexoffice_id = '99'`).toEqual([]);
  });

  it("legt an, archiviert Archivierte, verknüpft gleiche Nummern und nennt unbekannte Einheiten", async () => {
    const result = await run();
    expect(result.progress?.lexofficeArticles).toEqual({ imported: 2, linked: 1, known: 0 });
    expect(result.progress?.failed).toEqual([expect.objectContaining({ lexofficeId: "article/13", message: expect.stringContaining("Palette") })]);
    const rows = await sql`select number, description, unit, lexoffice_id, archived_at is not null as archived from articles order by number`;
    expect(rows.map((r) => [r.number, r.description, r.unit, r.lexoffice_id, r.archived])).toEqual([
      ["ALT-7", "Von Hand", "Std.", "14", false],
      ["P-11", "Probeartikel 11", "Stk.", "11", false],
      ["P-12", "Probeartikel 12", "Tag", "12", true],
    ]);
  });

  it("ein zweiter Abruf legt nichts doppelt an und überschreibt nichts", async () => {
    await sql`update articles set description = 'In Haben geändert' where lexoffice_id = '11'`;
    const result = await run();
    expect(result.progress?.lexofficeArticles).toEqual({ imported: 0, linked: 0, known: 3 });
    const [row] = await sql`select count(*)::int as count, max(description) filter (where lexoffice_id = '11') as description from articles`;
    expect(row).toMatchObject({ count: 3, description: "In Haben geändert" });
  });

  it("ein Nullbyte, das Postgres nicht speichert, hält den Abruf nicht an (#1910)", async () => {
    const result = await run({
      articles: [article("21", { title: "Null\u0000byte", note: "a\u0000b" }), article("22", { title: "Kiste\u0000", unitName: "Kis\u0000te" })],
    });
    expect(result.status).toBe("fertig");
    const [row] = await sql`select description, note from articles where lexoffice_id = '21'`;
    expect(row).toEqual({ description: "Nullbyte", note: "ab" });
    expect(result.progress?.failed).toEqual([expect.objectContaining({ lexofficeId: "article/22", number: "P-22 · Kiste" })]);
  });
});
