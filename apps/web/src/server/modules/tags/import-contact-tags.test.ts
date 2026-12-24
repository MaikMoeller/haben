import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Teil 2 von #2377: Tags aus einem Umzug an Kontakte, auch mehrmals hintereinander. Namen und Kontakte erfunden.
describe.skipIf(!testDatabaseUrl)("Tags aus einem Umzug (PostgreSQL, #2377)", () => {
  let sql: postgres.Sql;
  let tags: typeof import("./index.ts");
  let run: (wanted: Record<string, string[]>) => Promise<import("./index.ts").ImportedTags>;
  /** Ersetzt die Tags von Hand wie das Speichern am Kontakt */
  let byHand: (contactId: string, names: string[]) => Promise<unknown>;
  let nordwerk: string;
  let rheinpixel: string;
  const namesOf = async (contactId: string) => ((await tags.tagsOfContacts([contactId])).get(contactId) ?? []).map((t) => t.name);
  const tagId = async (name: string) => (await tags.listTags()).find((t) => t.name === name)!.id;
  const rename = async (from: string, to: string) => tags.renameTag("test-hand", await tagId(from), to);

  beforeAll(async () => {
    sql = await setupTestDb();
    tags = await import("./index.ts");
    const { withActor } = await import("../../db/actor.ts");
    run = (wanted) => withActor("test-umzug", (tx) => tags.importContactTags(tx, new Map(Object.entries(wanted))));
    byHand = (contactId, names) => withActor("test-hand", (tx) => tags.writeContactTags(tx, contactId, names));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate contact_tags, tags, contact_versions, contacts, company, audit_log cascade`;
    const rows = await sql<{ id: string }[]>`insert into contacts (name) values ('Nordwerk'), ('Rheinpixel') returning id`;
    [nordwerk, rheinpixel] = rows.map((r) => r.id) as [string, string];
  });

  it("legt fehlende Tags an, nimmt vorhandene in anderer Schreibweise und lässt von Hand gesetzte stehen", async () => {
    await byHand(nordwerk, ["Stammkunde"]);
    expect(await run({ [nordwerk]: ["Messe"], [rheinpixel]: ["STAMMKUNDE", "messe"] })).toEqual({
      assigned: 3,
      adjusted: [],
      unusable: [],
      gone: [],
      skipped: [],
    });
    expect(await namesOf(nordwerk)).toEqual(["Messe", "Stammkunde"]);
    expect(await namesOf(rheinpixel)).toEqual(["Messe", "Stammkunde"]);
  });

  it("nennt im Änderungsprotokoll den Akteur des Umzugs", async () => {
    await run({ [nordwerk]: ["Messe"] });
    const log = await sql`select table_name, action, actor from audit_log where table_name in ('tags', 'contact_tags') order by seq`;
    expect(log.map((r) => ({ ...r }))).toEqual([
      { table_name: "tags", action: "INSERT", actor: "test-umzug" },
      { table_name: "contact_tags", action: "INSERT", actor: "test-umzug" },
    ]);
  });

  it("schreibt beim zweiten Lauf nichts und übernimmt nur, was in der Quelle neu dazukam", async () => {
    await run({ [nordwerk]: ["Messe"] });
    const before = await sql`select count(*)::int as n from audit_log`;
    expect((await run({ [nordwerk]: ["Messe"] })).assigned).toBe(0);
    expect(await sql`select count(*)::int as n from audit_log`).toEqual(before);
    expect((await run({ [nordwerk]: ["Messe", "Nord"], [rheinpixel]: ["Messe"] })).assigned).toBe(2);
    expect(await namesOf(nordwerk)).toEqual(["Messe", "Nord"]);
    expect(await namesOf(rheinpixel)).toEqual(["Messe"]);
  });

  it("holt einen am Kontakt entfernten Tag nicht zurück, auch keinen, der von Hand gesetzt war", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await byHand(rheinpixel, ["Messe"]);
    await byHand(nordwerk, []);
    await byHand(rheinpixel, []);
    expect((await run({ [nordwerk]: ["Messe"], [rheinpixel]: ["Messe"] })).assigned).toBe(0);
    expect(await namesOf(nordwerk)).toEqual([]);
    expect(await namesOf(rheinpixel)).toEqual([]);
  });

  it("folgt einem umbenannten Tag: kein zweiter unter dem alten Namen, neue Zuordnungen am umbenannten", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Messe 2026");
    expect((await run({ [nordwerk]: ["Messe"], [rheinpixel]: ["Messe"] })).assigned).toBe(1);
    expect(await namesOf(nordwerk)).toEqual(["Messe 2026"]);
    expect(await namesOf(rheinpixel)).toEqual(["Messe 2026"]);
    expect(await tags.listTags()).toHaveLength(1);
  });

  it("nimmt den Tag, der heute so heißt, vor einem, der früher so hieß", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Archiv");
    await byHand(nordwerk, ["Archiv", "Messe"]);
    await run({ [rheinpixel]: ["Messe"] });
    expect(await namesOf(rheinpixel)).toEqual(["Messe"]);
  });

  it("hält einen neuen Tag der Quelle für einen eigenen, wenn ein anderer nur zwischendurch so hieß", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Nord");
    await rename("Nord", "Messe");
    await run({ [nordwerk]: ["Messe", "Nord"], [rheinpixel]: ["Nord"] });
    expect(await namesOf(rheinpixel)).toEqual(["Nord"]);
    expect(await namesOf(nordwerk)).toEqual(["Messe", "Nord"]);
  });

  it("ordnet den heutigen Tag zu, auch wenn der Kontakt den umbenannten früheren unter dessen neuem Namen bekam", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Archiv");
    await byHand(nordwerk, ["Archiv", "Messe"]);
    await byHand(rheinpixel, ["Archiv"]);
    expect(await run({ [rheinpixel]: ["Messe"] })).toMatchObject({ assigned: 1, gone: [], skipped: [] });
    expect(await namesOf(rheinpixel)).toEqual(["Archiv", "Messe"]);
  });

  it("holt einen am umbenannten Tag entfernten Kontakt nicht zurück", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Messe 2026");
    await byHand(rheinpixel, ["Messe 2026"]);
    await byHand(rheinpixel, []);
    expect((await run({ [rheinpixel]: ["Messe"] })).assigned).toBe(0);
    expect(await namesOf(rheinpixel)).toEqual([]);
  });

  it("holt einen umbenannten und dann gelöschten Tag auch unter dem letzten Namen nicht zurück", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Nord");
    await tags.deleteTag("test-hand", await tagId("Nord"));
    expect(await run({ [nordwerk]: ["Messe", "Nord"], [rheinpixel]: ["Nord"] })).toMatchObject({ assigned: 0, gone: ["Nord"], skipped: [] });
    expect(await tags.listTags()).toEqual([]);
  });

  it("lässt einen umbenannten, gelöschten Tag auch weg, wenn jemand den letzten Namen neu anlegt, und nennt ihn", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await rename("Messe", "Nord");
    await tags.deleteTag("test-hand", await tagId("Nord"));
    await byHand(rheinpixel, ["Nord"]);
    expect(await run({ [nordwerk]: ["Nord"] })).toMatchObject({ assigned: 0, gone: [], skipped: ["Nord"] });
    expect(await namesOf(nordwerk)).toEqual([]);
  });

  it("nimmt von zwei Tags, die früher so hießen, den zuletzt so benannten", async () => {
    await byHand(nordwerk, ["Messe"]);
    await rename("Messe", "Alt");
    await byHand(nordwerk, ["Messe"]);
    await rename("Messe", "Neu");
    await run({ [rheinpixel]: ["Messe"] });
    expect(await namesOf(rheinpixel)).toEqual(["Neu"]);
  });

  it("schreibt mehr Zuordnungen, als in eine Anweisung passen", async () => {
    const rows = await sql<{ id: string }[]>`insert into contacts (name) select 'K' || g from generate_series(1, 6000) g returning id`;
    const wanted = Object.fromEntries(rows.map((r, i) => [r.id, ["A", `T${i % 500}`]]));
    expect((await run(wanted)).assigned).toBe(12_000);
    expect((await run(wanted)).assigned).toBe(0);
    expect((await sql`select count(*)::int as n from contact_tags`)[0]!.n).toBe(12_000);
  }, 60_000);

  it("nennt einen Tag, den es heute neu gibt, wenn der Kontakt schon einen früheren dieses Namens hatte", async () => {
    await run({ [nordwerk]: ["Kunde", "Messe"] });
    await rename("Kunde", "Stammkunde");
    await tags.deleteTag("test-hand", await tagId("Messe"));
    await byHand(rheinpixel, ["Kunde", "Messe"]);
    expect(await run({ [nordwerk]: ["Kunde", "Messe"], [rheinpixel]: ["Kunde"] })).toEqual({
      assigned: 0,
      adjusted: [],
      unusable: [],
      gone: [],
      skipped: ["Kunde", "Messe"],
    });
    expect(await namesOf(nordwerk)).toEqual(["Stammkunde"]);
  });

  it("holt einen zusammengeführten Tag nicht zurück und nennt ihn nur, wenn eine neue Zuordnung ausfällt", async () => {
    await run({ [nordwerk]: ["Messen", "Messe"] });
    await tags.mergeTags("test-hand", await tagId("Messen"), await tagId("Messe"));
    expect(await run({ [nordwerk]: ["Messen", "Messe"] })).toEqual({ assigned: 0, adjusted: [], unusable: [], gone: [], skipped: [] });
    expect(await run({ [rheinpixel]: ["Messen"] })).toEqual({ assigned: 0, adjusted: [], unusable: [], gone: ["Messen"], skipped: [] });
    expect(await namesOf(nordwerk)).toEqual(["Messe"]);
    expect((await tags.listTags()).map((t) => t.name)).toEqual(["Messe"]);
  });

  it("legt einen gelöschten Tag nicht wieder an", async () => {
    await run({ [nordwerk]: ["Messe"] });
    await tags.deleteTag("test-hand", await tagId("Messe"));
    expect((await run({ [nordwerk]: ["Messe"] })).gone).toEqual([]);
    expect(await tags.listTags()).toEqual([]);
  });

  it("gleicht ungültige Namen an und nennt sie einmal, unbrauchbare immer", async () => {
    const lang = `Großkunde ${"x".repeat(40)}`;
    const wanted = { [nordwerk]: ["Messe, Köln", lang, "#VIP", " , "], [rheinpixel]: ["Messe, Köln"] };
    expect(await run(wanted)).toEqual({
      assigned: 4,
      adjusted: [
        { from: "Messe, Köln", name: "Messe Köln" },
        { from: lang, name: `Großkunde ${"x".repeat(30)}` },
      ],
      unusable: [" , "],
      gone: [],
      skipped: [],
    });
    expect(await namesOf(nordwerk)).toEqual([`Großkunde ${"x".repeat(30)}`, "Messe Köln", "VIP"]);
    expect(await run(wanted)).toEqual({ assigned: 0, adjusted: [], unusable: [" , "], gone: [], skipped: [] });
  });

  it("ordnet einen Tag nur einmal zu, wenn zwei Namen angeglichen gleich heißen", async () => {
    expect((await run({ [nordwerk]: ["Messe, Köln", "messe köln"] })).assigned).toBe(1);
    expect(await namesOf(nordwerk)).toEqual(["Messe Köln"]);
  });

  it("vergleicht klein geschrieben wie Postgres, nicht wie JavaScript", async () => {
    await run({ [nordwerk]: ["İzmir"] });
    await byHand(nordwerk, []);
    expect((await run({ [nordwerk]: ["İzmir"] })).assigned).toBe(0);
    expect(await namesOf(nordwerk)).toEqual([]);
  });

  it("schreibt ohne Namen nichts", async () => {
    expect(await run({})).toEqual({ assigned: 0, adjusted: [], unusable: [], gone: [], skipped: [] });
    expect(await run({ [nordwerk]: [] })).toEqual({ assigned: 0, adjusted: [], unusable: [], gone: [], skipped: [] });
  });
});
