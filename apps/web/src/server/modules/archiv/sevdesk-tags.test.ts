import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { json, sevdeskFakeFetch } from "./test-sevdesk-api.ts";

// #2377: Tags aus sevDesk an die Kontakte, beim Abruf und für fertige Umzüge aus dem Archiv. Alle Daten erfunden.
describe.skipIf(!testDatabaseUrl)("sevDesk: Tags an Kontakten (Postgres)", () => {
  const actor = "test-user";
  let sql: postgres.Sql;
  let sevdesk: typeof import("./sevdesk.ts");
  let catchUp: typeof import("./sevdesk-tags.ts").catchUpSevdeskContactTags;
  let tags: typeof import("../tags/index.ts");
  let tagStatus = 200;
  let tagList: { id: string; name: string }[] = [];
  let relations: { tag: string; object: string; id: string }[] = [];

  const contact = (id: string, name: string) => ({ id, objectName: "Contact", name, category: { id: "3", objectName: "Category" } });
  const relationRows = () =>
    relations.map((r, i) => ({ id: String(900 + i), tag: { id: r.tag, objectName: "Tag" }, object: { id: r.id, objectName: r.object } }));

  beforeAll(async () => {
    sql = await setupTestDb();
    sevdesk = await import("./sevdesk.ts");
    catchUp = (await import("./sevdesk-tags.ts")).catchUpSevdeskContactTags;
    tags = await import("../tags/index.ts");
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
            if (path === "/TagRelation") return list(relationRows());
            if (path === "/Tag") return tagStatus === 200 ? list(tagList) : json({ error: { message: "kaputt" } }, tagStatus);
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
    await leeren(sql)`truncate contact_tags, tags, contact_versions, contacts, lexoffice_imports, sevdesk_list_snapshots, audit_log cascade`;
    tagStatus = 200;
    tagList = [
      { id: "201", name: "Messe" },
      { id: "202", name: "Nord, Küste" },
    ];
    relations = [
      { tag: "201", object: "Contact", id: "8001" },
      { tag: "202", object: "Contact", id: "8001" },
      { tag: "201", object: "Voucher", id: "8002" },
      { tag: "201", object: "Contact", id: "8999" },
    ];
  });

  const fetchAll = async () => {
    await sevdesk.startSevdeskImport(actor, { wait: true });
    return (await sevdesk.latestSevdeskImport())!;
  };
  const assigned = async () =>
    (
      await sql<{ contact: string; tag: string }[]>`
        select c.name as contact, t.name as tag from contact_tags ct
        join contacts c on c.id = ct.contact_id join tags t on t.id = ct.tag_id order by c.name, t.name`
    ).map((r) => `${r.contact}: ${r.tag}`);
  /** Ein Umzug, der fertig war, bevor Haben Tags hatte: Archiv und Kontakte sind da, Tags und Merker nicht */
  const finishedBeforeTags = async () => {
    await fetchAll();
    await leeren(sql)`truncate contact_tags, tags, audit_log cascade`;
    await sql`update lexoffice_imports set progress = jsonb_set(progress - 'contactTags', '{failed}', '[]')`;
  };

  /** Lässt jede neue Zuordnung in der Datenbank scheitern, solange `work` läuft */
  const failing = async (work: () => Promise<unknown>) => {
    await sql`create function zz_kaputt() returns trigger language plpgsql as $$ begin raise exception 'kaputt'; end $$`;
    await sql`create trigger zz_kaputt before insert on contact_tags for each row execute function zz_kaputt()`;
    try {
      await work();
    } finally {
      await sql`drop trigger zz_kaputt on contact_tags`;
      await sql`drop function zz_kaputt()`;
    }
  };

  /** Wartet, bis eine andere Verbindung an einer Sperre hängt */
  const untilWaiting = () =>
    expect
      .poll(async () => (await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length, {
        timeout: 10_000,
      })
      .toBeGreaterThan(0);

  it("ordnet beim Abruf die Tags der Kontakte zu, nicht die von Belegen, und nennt einen angeglichenen Namen", async () => {
    const run = await fetchAll();
    expect(run.status).toBe("fertig");
    expect(await assigned()).toEqual(["Nordwerk GmbH: Messe", "Nordwerk GmbH: Nord Küste"]);
    expect(run.progress.contactTags).toBe(2);
    expect(run.progress.failed).toEqual([
      {
        lexofficeId: "sevdesk/tag/Nord, Küste",
        number: "Tag „Nord, Küste“",
        message: "heißt in Haben „Nord Küste“. Ein Tag hat dort kein Komma und höchstens 40 Zeichen.",
      },
    ]);
    expect((await sql`select distinct actor from audit_log where table_name in ('tags', 'contact_tags')`).map((r) => r.actor)).toEqual([actor]);
  });

  it("holt beim nächsten Abruf nichts Entferntes zurück, bringt aber neue Zuordnungen", async () => {
    await fetchAll();
    const { withActor } = await import("../../db/actor.ts");
    const [nordwerk] = await sql<{ id: string }[]>`select id from contacts where sevdesk_id = '8001'`;
    await withActor(actor, (tx) => tags.writeContactTags(tx, nordwerk!.id, ["Nord Küste"]));
    relations.push({ tag: "201", object: "Contact", id: "8002" });
    const run = await fetchAll();
    expect(await assigned()).toEqual(["Nordwerk GmbH: Nord Küste", "Rheinpixel: Messe"]);
    expect(run.progress.failed).toEqual([]);
  });

  it("nimmt die archivierten Tags, wenn sevDesk sie in diesem Abruf nicht liefert", async () => {
    await finishedBeforeTags();
    tagStatus = 500;
    expect((await fetchAll()).progress.failed.map((f) => f.number)).toEqual(["Tags", "Tag „Nord, Küste“"]);
    expect(await assigned()).toHaveLength(2);
  });

  it("holt einen Umzug von vor den Tags beim Start einmal nach, ohne sevDesk, mit eigenem Akteur", async () => {
    await finishedBeforeTags();
    await catchUp();
    expect(await assigned()).toEqual(["Nordwerk GmbH: Messe", "Nordwerk GmbH: Nord Küste"]);
    const run = (await sevdesk.latestSevdeskImport())!;
    expect(run.status).toBe("fertig");
    expect(run.progress.contactTags).toBe(2);
    expect(run.progress.failed.map((f) => f.number)).toEqual(["Tag „Nord, Küste“"]);
    expect((await sql`select distinct actor from audit_log where table_name in ('tags', 'contact_tags')`).map((r) => r.actor)).toEqual(["system:sevdesk-tags"]);

    const before = await sql`select count(*)::int as n from audit_log`;
    await catchUp();
    expect(await sql`select count(*)::int as n from audit_log`).toEqual(before);
    expect((await sevdesk.latestSevdeskImport())!.progress).toEqual(run.progress);
  });

  it("holt auch nach, wenn der letzte Abruf durch einen Neustart auf „läuft“ stehen blieb", async () => {
    await finishedBeforeTags();
    await sql`update lexoffice_imports set status = 'laeuft'`;
    await catchUp();
    expect(await assigned()).toHaveLength(2);
  });

  it("überschreibt beim Nachholen keinen Stand, der inzwischen in den Lauf geschrieben wurde", async () => {
    await finishedBeforeTags();
    let pending: Promise<void> | undefined;
    await sql.begin(async (tx) => {
      await tx`update lexoffice_imports set progress = jsonb_set(progress, '{done}', '500')`;
      pending = catchUp();
      await untilWaiting();
    });
    await pending;
    expect((await sevdesk.latestSevdeskImport())!.progress).toMatchObject({ done: 500, contactTags: 2 });
  });

  it("verklemmt sich nicht mit einem Abruf, der ins Änderungsprotokoll und danach eine Zeile zum Lauf schreibt", async () => {
    await finishedBeforeTags();
    let pending: Promise<void> | undefined;
    await sql.begin(async (tx) => {
      await tx`insert into contacts (name) values ('Hafenkante')`;
      pending = catchUp();
      await untilWaiting();
      await tx`insert into sevdesk_list_snapshots (endpoint, import_id, raw) select 'Neue Liste', id, '[]' from lexoffice_imports`;
    });
    await pending;
    expect(await assigned()).toHaveLength(2);
  });

  it("beendet den Umzug trotz eines Fehlers im Schritt; das Nachholen räumt den offenen Punkt weg", async () => {
    await failing(fetchAll);
    const run = (await sevdesk.latestSevdeskImport())!;
    expect(run.status).toBe("fertig");
    expect(run.progress.contactTags).toBeUndefined();
    expect(run.progress.failed.map((f) => f.number)).toEqual(["Tags der Kontakte"]);
    expect(await assigned()).toEqual([]);
    await catchUp();
    expect(await assigned()).toHaveLength(2);
    expect((await sevdesk.latestSevdeskImport())!.progress.failed.map((f) => f.number)).toEqual(["Tag „Nord, Küste“"]);
  });

  it("nennt unbrauchbare und in Haben gelöschte Tags mit dem Grund", async () => {
    await fetchAll();
    await tags.deleteTag(actor, (await tags.listTags()).find((t) => t.name === "Messe")!.id);
    tagList.push({ id: "203", name: "#" });
    relations.push({ tag: "201", object: "Contact", id: "8002" }, { tag: "203", object: "Contact", id: "8002" });
    expect((await fetchAll()).progress.failed.map((f) => [f.number, f.message])).toEqual([
      ["Tag „#“", "nicht übernommen, es bleibt kein Name übrig."],
      ["Tag „Messe“", expect.stringContaining("gelöscht oder mit einem anderen zusammengeführt")],
    ]);
  });

  it("nennt eine Zuordnung, die ausbleibt, weil der Kontakt einen früheren Tag dieses Namens hatte", async () => {
    await fetchAll();
    await tags.renameTag(actor, (await tags.listTags()).find((t) => t.name === "Messe")!.id, "Archiv");
    const { withActor } = await import("../../db/actor.ts");
    const [rheinpixel] = await sql<{ id: string }[]>`select id from contacts where sevdesk_id = '8002'`;
    await withActor(actor, (tx) => tags.writeContactTags(tx, rheinpixel!.id, ["Messe"]));
    expect((await fetchAll()).progress.failed.map((f) => [f.number, f.message])).toEqual([["Tag „Messe“", expect.stringContaining("früher so hieß")]]);
  });

  it("lässt beim Start einen laufenden Umzug und einen ohne Tags im Archiv in Ruhe", async () => {
    await catchUp();
    await finishedBeforeTags();
    const { importControllersFor } = await import("./umzug-lauf.ts");
    const [run] = await sql<{ id: string }[]>`update lexoffice_imports set status = 'laeuft' returning id`;
    importControllersFor("sevdesk").set(run!.id, new AbortController());
    await catchUp();
    importControllersFor("sevdesk").delete(run!.id);
    expect(await assigned()).toEqual([]);
    await leeren(sql)`truncate sevdesk_list_snapshots`;
    await catchUp();
    expect(await assigned()).toEqual([]);
    expect((await sevdesk.latestSevdeskImport())!.progress.contactTags).toBeUndefined();
  });
});
