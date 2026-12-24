import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Tags an Kontakten (PostgreSQL, #2377)", () => {
  let sql: postgres.Sql;
  let tags: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "test-tags";
  const input = (name: string, extra: { tags?: string[] } = {}) => ({
    kundennummer: "",
    name,
    strasse: "",
    plz: "",
    ort: "",
    land: "DE",
    email: "",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
    ...extra,
  });
  /** Anlegen ohne Kontakt; in der App entsteht ein Tag nur beim Speichern eines Kontakts (`ensureTags`) */
  let createTag: (actor: string, name: string) => Promise<{ id: string; name: string }>;
  const namesOf = async (contactId: string) => ((await tags.tagsOfContacts([contactId])).get(contactId) ?? []).map((t) => t.name);

  beforeAll(async () => {
    sql = await setupTestDb();
    tags = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    const { withActor } = await import("../../db/actor.ts");
    const { ensureTags } = await import("./tags.ts");
    createTag = async (who, name) => (await withActor(who, (tx) => ensureTags(tx, [name])))[0]!;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate contact_tags, tags, contact_versions, contacts, company, audit_log cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  });

  it("legt Tags beim Speichern des Kontakts an, ohne Doppelte in anderer Schreibweise", async () => {
    const nordwerk = await stammdaten.createContact(actor, input("Nordwerk", { tags: ["Messe 2026", " #stammkunde", "messe  2026"] }));
    expect(await namesOf(nordwerk.id)).toEqual(["Messe 2026", "stammkunde"]);
    const rhein = await stammdaten.createContact(actor, input("Rheinpixel", { tags: ["STAMMKUNDE"] }));
    // Der vorhandene Tag gilt, in seiner Schreibweise
    expect(await namesOf(rhein.id)).toEqual(["stammkunde"]);
    expect(await tags.listTags()).toEqual([
      { id: expect.any(String), name: "Messe 2026", uses: 1 },
      { id: expect.any(String), name: "stammkunde", uses: 2 },
    ]);
  });

  it("lässt die Tags beim Speichern ohne Angabe stehen und ersetzt sie mit Angabe", async () => {
    const contact = await stammdaten.createContact(actor, input("Nordwerk", { tags: ["A", "B"] }));
    await stammdaten.updateContact(actor, contact.id, input("Nordwerk GmbH"));
    expect(await namesOf(contact.id)).toEqual(["A", "B"]);
    await stammdaten.updateContact(actor, contact.id, input("Nordwerk GmbH", { tags: ["B", "C"] }));
    expect(await namesOf(contact.id)).toEqual(["B", "C"]);
    await stammdaten.updateContact(actor, contact.id, input("Nordwerk GmbH", { tags: [] }));
    expect(await namesOf(contact.id)).toEqual([]);
  });

  it("schreibt Zuordnen und Entfernen ins Änderungsprotokoll, eine bleibende Zuordnung nicht", async () => {
    const contact = await stammdaten.createContact(actor, input("Nordwerk", { tags: ["A", "B"] }));
    await stammdaten.updateContact(actor, contact.id, input("Nordwerk", { tags: ["B", "C"] }));
    const log = await sql<{ action: string; name: string | null }[]>`
      select a.action, t.name from audit_log a
      left join tags t on t.id = coalesce(a.new_value ->> 'tag_id', a.old_value ->> 'tag_id')::uuid
      where a.table_name = 'contact_tags' order by a.id`;
    expect(log).toEqual([
      { action: "INSERT", name: "A" },
      { action: "INSERT", name: "B" },
      { action: "DELETE", name: "A" },
      { action: "INSERT", name: "C" },
    ]);
    const actors = await sql`select distinct actor from audit_log where table_name in ('tags', 'contact_tags')`;
    expect(actors.map((row) => row.actor)).toEqual([actor]);
  });

  it("prüft Namen in Datenbank und Modul gleich: Länge, Komma, eindeutig ohne Groß- und Kleinschreibung", async () => {
    await expect(createTag(actor, "x".repeat(41))).rejects.toThrow("höchstens 40 Zeichen");
    await expect(createTag(actor, "A, B")).rejects.toThrow("kein Komma");
    await expect(createTag(actor, "  ")).rejects.toThrow("braucht einen Namen");
    const messe = await createTag(actor, "Messe");
    expect(await createTag(actor, "MESSE")).toEqual(messe);
    await expect(sql`insert into tags (name) values ('messe')`).rejects.toThrow(/tags_name_key/);
    await expect(sql`insert into tags (name) values (' Leer')`).rejects.toThrow(/tags_name/);
    await expect(sql`insert into tags (name) values ('A,B')`).rejects.toThrow(/tags_name/);
  });

  it("benennt um, auch nur die Schreibweise, aber nicht auf den Namen eines anderen Tags", async () => {
    const messe = await createTag(actor, "messe");
    const nord = await createTag(actor, "Nord");
    await tags.renameTag(actor, messe.id, "Messe");
    await expect(tags.renameTag(actor, nord.id, "MESSE")).rejects.toThrow("Einen Tag „MESSE“ gibt es schon");
    expect((await tags.listTags()).map((t) => t.name)).toEqual(["Messe", "Nord"]);
  });

  it("führt zusammen: wer beide hatte, behält einen, der alte Tag ist weg", async () => {
    const beide = await stammdaten.createContact(actor, input("Beide", { tags: ["Messe", "Messen"] }));
    const alt = await stammdaten.createContact(actor, input("Nur alt", { tags: ["Messen"] }));
    const [messe, messen] = await tags.listTags();
    await tags.mergeTags(actor, messen!.id, messe!.id);
    expect(await namesOf(beide.id)).toEqual(["Messe"]);
    expect(await namesOf(alt.id)).toEqual(["Messe"]);
    expect(await tags.listTags()).toEqual([{ id: messe!.id, name: "Messe", uses: 2 }]);
    await expect(tags.mergeTags(actor, messe!.id, messe!.id)).rejects.toThrow("anderen Tag");
    const deleted = await sql`select count(*)::int as n from audit_log where table_name = 'tags' and action = 'DELETE'`;
    expect(deleted[0]!.n).toBe(1);
  });

  it("löscht einen Tag samt Zuordnungen und nennt ihre Zahl", async () => {
    const contact = await stammdaten.createContact(actor, input("Nordwerk", { tags: ["Messe", "Nord"] }));
    const [messe] = await tags.listTags();
    expect(await tags.deleteTag(actor, messe!.id)).toBe(1);
    expect(await namesOf(contact.id)).toEqual(["Nord"]);
    await expect(tags.deleteTag(actor, messe!.id)).rejects.toThrow("nicht gefunden");
  });

  it("hängt mit Kaskade am Kontakt, ohne am Tag, und lehnt TRUNCATE ab", async () => {
    // Wer einen Kontakt löscht (#3830), löscht seine Zuordnungen mit
    const fks = await sql<{ conname: string; confdeltype: string }[]>`
      select conname, confdeltype from pg_constraint where conrelid = 'contact_tags'::regclass and contype = 'f' order by conname`;
    expect(fks).toEqual([
      { conname: "contact_tags_contact_id_contacts_id_fk", confdeltype: "c" },
      { conname: "contact_tags_tag_id_tags_id_fk", confdeltype: "a" },
    ]);
    await stammdaten.createContact(actor, input("Nordwerk", { tags: ["Messe"] }));
    await expect(sql`delete from tags`).rejects.toThrow(/contact_tags_tag_id_tags_id_fk/);
    await expect(sql`truncate contact_tags`).rejects.toThrow();
    await expect(sql`truncate tags cascade`).rejects.toThrow();
  });

  it("filtert die Kontaktliste mit ODER über mehrere Tags", async () => {
    const a = await stammdaten.createContact(actor, input("A", { tags: ["Messe"] }));
    const b = await stammdaten.createContact(actor, input("B", { tags: ["Nord"] }));
    await stammdaten.createContact(actor, input("C", { tags: ["Süd"] }));
    await stammdaten.createContact(actor, input("D"));
    const [messe, nord] = await tags.listTags();
    expect((await stammdaten.listContacts(false, undefined, "", [messe!.id, nord!.id])).map((c) => c.id)).toEqual([a.id, b.id]);
    expect(await stammdaten.listContacts(false, undefined, "", [])).toHaveLength(4);
  });
});
