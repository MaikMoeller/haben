import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sevdeskFakeFetch } from "./test-sevdesk-api.ts";

// #2378: Notizen aus sevDesk an die Kontakte, beim Abruf und für fertige Umzüge aus dem Archiv. Alle Daten erfunden.
describe.skipIf(!testDatabaseUrl)("sevDesk: Notizen an Kontakten (Postgres)", () => {
  const actor = "test-user";
  let sql: postgres.Sql;
  let sevdesk: typeof import("./sevdesk.ts");
  let catchUp: typeof import("./sevdesk-notizen.ts").catchUpSevdeskContactNotes;
  let stammdaten: typeof import("../stammdaten/index.ts");
  let feed: object[] = [];

  const contact = (id: string, name: string) => ({ id, objectName: "Contact", name, category: { id: "3", objectName: "Category" } });
  const entry = (id: string, text: string, over: { object?: string; objectId?: string; type?: string; create?: string; update?: string } = {}) => ({
    id,
    objectName: "Feed",
    create: over.create ?? "2025-03-14T09:12:01+01:00",
    update: over.update ?? over.create ?? "2025-03-14T09:12:01+01:00",
    object: { id: over.objectId ?? "8001", objectName: over.object ?? "Contact" },
    text,
    type: { id: over.type ?? "1", objectName: "FeedType" },
    user: { id: "11", objectName: "SevUser" },
  });

  beforeAll(async () => {
    sql = await setupTestDb();
    sevdesk = await import("./sevdesk.ts");
    catchUp = (await import("./sevdesk-notizen.ts")).catchUpSevdeskContactNotes;
    stammdaten = await import("../stammdaten/index.ts");
    const importPkg = await import("@haben/import");
    sevdesk.setSevdeskClientFactory(
      (o) =>
        new importPkg.SevdeskClient({
          ...o,
          minIntervalMs: 0,
          maxRetries: 0,
          sleep: async () => {},
          fetch: sevdeskFakeFetch(({ path, list }) => {
            if (path === "/Contact") return list([contact("8001", "Nordwerk GmbH"), contact("8002", "Rheinpixel")]);
            if (path === "/Feed") return list(feed);
            return undefined;
          }),
        }),
    );
    await sevdesk.saveSevdeskKey(actor, "0123456789abcdef0123456789abcdef");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate contact_notes, contact_versions, contacts, lexoffice_imports, legacy_feed_entries, sevdesk_list_snapshots, audit_log cascade`;
    feed = [
      entry("301", "Kunde seit der Messe"),
      entry("302", "null", { type: "2" }),
      entry("303", "Zahlt per Lastschrift", { objectId: "8002", create: "2026-01-05T08:00:00+01:00" }),
      entry("304", "Notiz am Beleg", { object: "Voucher", objectId: "9111" }),
      entry("305", "Kontakt fehlt in Haben", { objectId: "8999" }),
      entry("306", "  ", {}),
    ];
  });

  const fetchAll = async () => {
    await sevdesk.startSevdeskImport(actor, { wait: true });
    return (await sevdesk.latestSevdeskImport())!;
  };
  const stored = async () =>
    (await sql`select c.name, n.text from contact_notes n join contacts c on c.id = n.contact_id order by c.name, n.created_at, n.text`).map(
      (row) => `${row.name}: ${row.text}`,
    );
  const idOf = async (externalId: string) => (await sql`select id from contact_notes where external_id = ${externalId}`)[0]!.id as string;
  /** Ein Umzug, der fertig war, bevor Haben Notizen hatte: Archiv und Kontakte sind da, Notizen und Merker nicht */
  const finishedBeforeNotes = async () => {
    await fetchAll();
    await leeren(sql)`truncate contact_notes, audit_log cascade`;
    await sql`update lexoffice_imports set progress = progress - 'contactNotes'`;
  };

  it("übernimmt beim Abruf die Notizen an Kontakten mit ihrer Zeit, nicht Systemeinträge und Notizen an Belegen", async () => {
    const run = await fetchAll();
    expect(run.status).toBe("fertig");
    expect(run.progress.failed).toEqual([]);
    expect(run.progress.contactNotes).toBe(2);
    expect(await stored()).toEqual(["Nordwerk GmbH: Kunde seit der Messe", "Rheinpixel: Zahlt per Lastschrift"]);
    const [note] =
      await sql`select extract(epoch from created_at)::int as created_at, created_by, updated_at, source, external_id from contact_notes where external_id = '301'`;
    expect(note).toEqual({ created_at: Date.parse("2025-03-14T08:12:01Z") / 1000, created_by: actor, updated_at: null, source: "sevdesk", external_id: "301" });
  });

  it("legt beim nächsten Abruf nichts doppelt an, bringt Neues und holt Gelöschtes nicht zurück", async () => {
    await fetchAll();
    await stammdaten.deleteContactNote(actor, await idOf("301"));
    feed.push(entry("307", "Neue Notiz", { objectId: "8002", create: "2026-02-01T08:00:00+01:00" }));
    const run = await fetchAll();
    expect(await stored()).toEqual(["Rheinpixel: Zahlt per Lastschrift", "Rheinpixel: Neue Notiz"]);
    expect(run.progress.contactNotes).toBe(1);
  });

  it("folgt einer in sevDesk bearbeiteten Notiz, solange sie in Haben unverändert ist", async () => {
    await fetchAll();
    await stammdaten.updateContactNote(actor, await idOf("303"), "Zahlt per Überweisung");
    feed[0] = entry("301", "Kunde seit der Messe 2024", { update: "2026-03-01T10:00:00+01:00" });
    feed[2] = entry("303", "Zahlt gar nicht", { objectId: "8002", create: "2026-01-05T08:00:00+01:00", update: "2026-03-01T10:00:00+01:00" });
    await fetchAll();
    expect(await stored()).toEqual(["Nordwerk GmbH: Kunde seit der Messe 2024", "Rheinpixel: Zahlt per Überweisung"]);
    expect((await sql`select updated_at from contact_notes where external_id = '301'`)[0]!.updated_at).toBeNull();
    const before = await sql`select count(*)::int as n from audit_log where table_name = 'contact_notes'`;
    await fetchAll();
    expect(await sql`select count(*)::int as n from audit_log where table_name = 'contact_notes'`).toEqual(before);
  });

  it("bringt die Notizen wieder mit, wenn der Abruf einen gelöschten Kontakt neu anlegt", async () => {
    await fetchAll();
    const [nordwerk] = await sql`select id from contacts where sevdesk_id = '8001'`;
    await stammdaten.deleteContact(actor, nordwerk!.id as string);
    expect(await stored()).toEqual(["Rheinpixel: Zahlt per Lastschrift"]);
    await fetchAll();
    expect(await stored()).toEqual(["Nordwerk GmbH: Kunde seit der Messe", "Rheinpixel: Zahlt per Lastschrift"]);
  });

  it("holt einen Umzug von vor den Notizen beim Start einmal nach, ohne sevDesk, mit eigenem Akteur", async () => {
    await finishedBeforeNotes();
    await catchUp();
    expect(await stored()).toHaveLength(2);
    const run = (await sevdesk.latestSevdeskImport())!;
    expect(run.status).toBe("fertig");
    expect(run.progress.contactNotes).toBe(2);
    expect((await sql`select distinct actor from audit_log where table_name = 'contact_notes'`).map((r) => r.actor)).toEqual(["system:sevdesk-notizen"]);

    const before = await sql`select count(*)::int as n from audit_log`;
    await catchUp();
    expect(await sql`select count(*)::int as n from audit_log`).toEqual(before);
  });

  it("beendet den Umzug trotz eines Fehlers im Schritt; das Nachholen räumt den offenen Punkt weg", async () => {
    await sql`create function zz_kaputt() returns trigger language plpgsql as $$ begin raise exception 'kaputt'; end $$`;
    await sql`create trigger zz_kaputt before insert on contact_notes for each row execute function zz_kaputt()`;
    try {
      await fetchAll();
    } finally {
      await sql`drop trigger zz_kaputt on contact_notes`;
      await sql`drop function zz_kaputt()`;
    }
    const run = (await sevdesk.latestSevdeskImport())!;
    expect(run.status).toBe("fertig");
    expect(run.progress.contactNotes).toBeUndefined();
    expect(run.progress.failed.map((f) => f.number)).toEqual(["Notizen der Kontakte"]);
    await catchUp();
    expect(await stored()).toHaveLength(2);
    expect((await sevdesk.latestSevdeskImport())!.progress.failed).toEqual([]);
  });

  it("übernimmt neue Notizen auch, wenn eine bekannte in sevDesk jetzt an einem anderen Kontakt hängt", async () => {
    await fetchAll();
    feed[0] = entry("301", "Kunde seit der Messe", { objectId: "8002", update: "2026-03-01T10:00:00+01:00" });
    feed.push(entry("307", "Neue Notiz", { objectId: "8002", create: "2026-02-01T08:00:00+01:00" }));
    const { progress } = await fetchAll();
    expect(progress.failed).toEqual([]);
    // Gezählt wird, was wirklich neu ist; die bekannte bleibt, wo sie ist
    expect(progress.contactNotes).toBe(1);
    expect(await stored()).toEqual(["Nordwerk GmbH: Kunde seit der Messe", "Rheinpixel: Zahlt per Lastschrift", "Rheinpixel: Neue Notiz"]);
  });

  it("lässt eine umgehängte Notiz dem Text in sevDesk folgen und bringt eine gelöschte nicht am neuen Kontakt zurück", async () => {
    await fetchAll();
    feed[0] = entry("301", "Kunde seit 2024", { objectId: "8002", update: "2026-03-01T10:00:00+01:00" });
    await fetchAll();
    expect(await stored()).toEqual(["Nordwerk GmbH: Kunde seit 2024", "Rheinpixel: Zahlt per Lastschrift"]);
    await stammdaten.deleteContactNote(actor, await idOf("301"));
    expect((await fetchAll()).progress.contactNotes).toBe(0);
    expect(await stored()).toEqual(["Rheinpixel: Zahlt per Lastschrift"]);
  });

  it("legt mehr Notizen an, als in ein Einfügen passen, und beim zweiten Abruf keine doppelt", async () => {
    feed = Array.from({ length: 1001 }, (_, i) => entry(`9${i}`, `Notiz ${i}`));
    expect((await fetchAll()).progress.contactNotes).toBe(1001);
    expect(await stored()).toHaveLength(1001);
    expect((await fetchAll()).progress.contactNotes).toBe(0);
  });

  it("nimmt bei einer in sevDesk bearbeiteten Notiz die Zeit, zu der sie geschrieben wurde", async () => {
    feed = [entry("301", "Bearbeitet", { create: "2025-03-14T09:12:01+01:00", update: "2026-03-01T10:00:00+01:00" })];
    await fetchAll();
    const [note] = await sql`select extract(epoch from created_at)::int as zeit from contact_notes`;
    expect(note!.zeit).toBe(Date.parse("2025-03-14T08:12:01Z") / 1000);
  });

  it("lässt beim Start einen laufenden Umzug und einen ohne Notizen im Archiv in Ruhe", async () => {
    await catchUp();
    await finishedBeforeNotes();
    const { importControllersFor } = await import("./umzug-lauf.ts");
    const [run] = await sql<{ id: string }[]>`update lexoffice_imports set status = 'laeuft' returning id`;
    importControllersFor("sevdesk").set(run!.id, new AbortController());
    await catchUp();
    importControllersFor("sevdesk").delete(run!.id);
    expect(await stored()).toEqual([]);
    await leeren(sql)`truncate legacy_feed_entries`;
    await catchUp();
    expect((await sevdesk.latestSevdeskImport())!.progress.contactNotes).toBeUndefined();
  });
});
