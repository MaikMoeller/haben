import { aufzeichnenderFetch, SevdeskClient, sevdeskSicherungsplan, speicherImArbeitsspeicher, teilBauen } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { type SevdeskFakeRequest, sevdeskFakeFetch } from "./test-sevdesk-api.ts";

// #3775: Kopf- und Fußtexte aus sevDesk einzeln als Textbausteine übernehmen, gleich ob der Abruf über den Token oder aus
// einer Sicherung aus der Web-Oberfläche kam
const template = (id: string, name: string, objectType: string, textType: string, main: string, text: string, category = "DOCUMENT") => ({
  id,
  objectName: "TextTemplate",
  name,
  objectType,
  textType,
  category,
  main,
  text,
});
const TEMPLATES = [
  template("1", "Rechnung Kopf", "RE", "HEAD", "1", "<p>Guten Tag,</p><p>wir berechnen:</p>"),
  template("2", "Rechnung Fuß", "RE", "FOOT", "0", "<p>Fragen an [%KONTAKTPERSON%]</p>"),
  template("3", "Leer", "AN", "HEAD", "0", "<p></p>"),
  template("4", "Zu lang", "AN", "FOOT", "0", "x".repeat(2001)),
  template("5", "E-Mail", "RE", "TEXT", "1", "Anbei die Rechnung", "MAIL"),
  template("6", "Signatur", "ALL", "SIGNATURE", "1", "Muster GmbH", "MAIL"),
];

describe.skipIf(!testDatabaseUrl)("sevDesk: Kopf- und Fußtexte als Textbausteine (Postgres)", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const actor = "test-user";
  let sql: postgres.Sql;
  let sevdesk: typeof import("./sevdesk.ts");
  let web: typeof import("./sevdesk-web.ts");
  let texts: typeof import("./sevdesk-textbausteine.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let templates: object[] = TEMPLATES;
  const konto = ({ path, list }: SevdeskFakeRequest) => (path === "/TextTemplate" ? list(templates) : undefined);

  beforeAll(async () => {
    sql = await setupTestDb();
    sevdesk = await import("./sevdesk.ts");
    web = await import("./sevdesk-web.ts");
    texts = await import("./sevdesk-textbausteine.ts");
    stammdaten = await import("../stammdaten/index.ts");
    sevdesk.setSevdeskClientFactory((o) => new SevdeskClient({ ...o, minIntervalMs: 0, maxRetries: 0, sleep: async () => {}, fetch: sevdeskFakeFetch(konto) }));
    await sevdesk.saveSevdeskKey(actor, TOKEN);
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    templates = TEMPLATES;
    await leeren(sql)`truncate text_blocks, sevdesk_list_snapshots cascade`;
  });

  const perToken = () => sevdesk.startSevdeskImport(actor, { wait: true });
  /** Wie das Skript im Browser: der Plan über die Aufzeichnung, alles in einem Teil */
  async function perSicherung() {
    const speicher = speicherImArbeitsspeicher();
    const origin = "https://my.sevdesk.de";
    const { fetch } = aufzeichnenderFetch({ fetch: sevdeskFakeFetch(konto), speicher, origin, baseUrl: `${origin}/api/v1` });
    const stichtag = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    await sevdeskSicherungsplan(new SevdeskClient({ apiKey: "web-sitzung", baseUrl: `${origin}/api/v1`, fetch, minIntervalMs: 0, maxRetries: 0 }), {
      stichtag,
    });
    const kopf = { sicherung: crypto.randomUUID(), erstellt: new Date().toISOString(), stichtag, origin };
    await web.startSevdeskWebImport(actor, [{ name: "teil-1.zip", bytes: teilBauen(kopf, 1, 1, [...speicher.antworten]) }], { wait: true });
  }
  const bausteine = () => sql`select sevdesk_id, name, kind, text, standard_fuer, contact_id from text_blocks order by sevdesk_id`;

  for (const [weg, abrufen] of [
    ["mit Token", perToken],
    ["aus einer Sicherung der Web-Oberfläche", perSicherung],
  ] as const) {
    it(`zeigt die Vorschau und übernimmt nur Ausgewähltes, ohne Standard (${weg})`, async () => {
      await abrufen();
      expect((await texts.previewSevdeskTextBlocks()).map((r) => [r.externalId, r.kind, r.main, r.placeholders, r.status, r.grund])).toEqual([
        ["1", "kopf", true, [], "neu", null],
        ["2", "fuss", false, ["[%KONTAKTPERSON%]"], "neu", null],
        ["3", "kopf", false, [], "ausgeschlossen", "Text fehlt"],
        ["4", "fuss", false, [], "ausgeschlossen", "Text länger als 2000 Zeichen"],
      ]);

      expect(await texts.takeOverSevdeskTextBlocks(actor, ["1"])).toEqual({ created: 1 });
      const kopf = { sevdesk_id: "1", name: "Rechnung Kopf", kind: "kopf", text: "Guten Tag,\nwir berechnen:", standard_fuer: null, contact_id: null };
      expect(await bausteine()).toEqual([kopf]);
      expect((await texts.previewSevdeskTextBlocks()).map((r) => r.status)).toEqual(["vorhanden", "neu", "ausgeschlossen", "ausgeschlossen"]);

      expect(await texts.takeOverSevdeskTextBlocks(actor, ["2"])).toEqual({ created: 1 });
      const fuss = {
        sevdesk_id: "2",
        name: "Rechnung Fuß",
        kind: "fuss",
        text: "Fragen an [%KONTAKTPERSON%]",
        standard_fuer: null,
        contact_id: null,
      };
      expect(await bausteine()).toEqual([kopf, fuss]);
    });
  }

  it("verdoppelt beim zweiten Lauf nichts und lässt einen geänderten Baustein unverändert, auch über den anderen Weg", async () => {
    await perToken();
    await texts.takeOverSevdeskTextBlocks(actor, ["1"]);
    const [block] = await stammdaten.listTextBlocks();
    await stammdaten.updateTextBlock(actor, block!.id, { name: "Meine Einleitung", kind: "kopf", text: "Moin,", standardFuer: "rechnung" });

    // In sevDesk inzwischen geändert: Der Baustein in Haben bleibt trotzdem
    templates = [template("1", "Neu benannt", "RE", "FOOT", "1", "Anderer Text"), TEMPLATES[1]!];
    await perSicherung();
    expect((await texts.previewSevdeskTextBlocks()).map((r) => [r.externalId, r.status])).toEqual([
      ["1", "vorhanden"],
      ["2", "neu"],
    ]);
    expect(await texts.takeOverSevdeskTextBlocks(actor, ["1", "2", "2"])).toEqual({ created: 1 });
    expect((await bausteine()).map((b) => [b.sevdesk_id, b.name, b.kind, b.text, b.standard_fuer])).toEqual([
      ["1", "Meine Einleitung", "kopf", "Moin,", "rechnung"],
      ["2", "Rechnung Fuß", "fuss", "Fragen an [%KONTAKTPERSON%]", null],
    ]);
  });

  it("kennt auch einen archivierten Baustein wieder; ein gelöschter steht wieder zur Auswahl", async () => {
    await perToken();
    await texts.takeOverSevdeskTextBlocks(actor, ["1", "2"]);
    const [fuss, kopf] = await stammdaten.listTextBlocks();
    await stammdaten.setTextBlockArchived(actor, kopf!.id, true);
    await stammdaten.deleteTextBlock(actor, fuss!.id);
    expect((await texts.previewSevdeskTextBlocks()).slice(0, 2).map((r) => r.status)).toEqual(["vorhanden", "neu"]);
    expect(await texts.takeOverSevdeskTextBlocks(actor, ["1"])).toEqual({ created: 0 });
  });

  it("legt bei gleichzeitigen Übernahmen jeden Baustein einmal an, auch wenn sie alle Verbindungen des Pools belegen", async () => {
    await perToken();
    const results = await Promise.all(Array.from({ length: 12 }, () => texts.takeOverSevdeskTextBlocks(actor, ["1", "2"])));
    expect(results.map((r) => r.created).sort()).toEqual([...Array(11).fill(0), 2]);
    expect(await bausteine()).toHaveLength(2);
  }, 20_000);

  it("wartet auf eine Übernahme, die schon gelesen, aber noch nicht geschrieben hat, und legt dann nichts doppelt an", async () => {
    await perToken();
    const { beide } = await sql.begin(async (tx) => {
      // Lesen geht, Schreiben wartet: So steht die erste Übernahme sicher zwischen Lesen und Anlegen, während die zweite beginnt
      await tx`lock table text_blocks in share mode`;
      const beide = Promise.allSettled([texts.takeOverSevdeskTextBlocks(actor, ["1"]), texts.takeOverSevdeskTextBlocks(actor, ["1"])]);
      const wartende = () => tx`select 1 from pg_locks where not granted and database = (select oid from pg_database where datname = current_database())`;
      await expect.poll(wartende, { timeout: 20_000 }).toHaveLength(2);
      // Verpackt: Ein zurückgegebenes Promise würde sql.begin noch vor dem Freigeben der Sperre abwarten
      return { beide };
    });
    const ergebnisse = (await beide).map((r) => (r.status === "fulfilled" ? r.value.created : String(r.reason?.cause ?? r.reason)));
    expect(ergebnisse.sort()).toEqual([0, 1]);
    expect(await bausteine()).toHaveLength(1);
  }, 60_000);

  it("lässt je Kennung aus sevDesk nur einen Textbaustein zu, ohne Kennung beliebig viele", async () => {
    await sql`insert into text_blocks (name, kind, text) values ('A', 'kopf', 'a'), ('B', 'kopf', 'b')`;
    await sql`insert into text_blocks (name, kind, text, sevdesk_id) values ('C', 'kopf', 'c', '1')`;
    await expect(sql`insert into text_blocks (name, kind, text, sevdesk_id) values ('D', 'fuss', 'd', '1')`).rejects.toThrow(/text_blocks_sevdesk_id_unique/);
  });

  it("nennt eine fehlende oder zu lange Bezeichnung als Grund und nimmt genau 200 und 2000 Zeichen", async () => {
    const mit = (id: string, name: string, text: string) => template(id, name, "RE", "HEAD", "0", text);
    templates = [mit("11", " ", "Guten Tag"), mit("12", "n".repeat(201), "Guten Tag"), mit("13", "n".repeat(200), "x".repeat(2000))];
    await perToken();
    expect((await texts.previewSevdeskTextBlocks()).map((r) => [r.externalId, r.status, r.grund])).toEqual([
      ["11", "ausgeschlossen", "Bezeichnung fehlt"],
      ["12", "ausgeschlossen", "Bezeichnung länger als 200 Zeichen"],
      ["13", "neu", null],
    ]);
    await expect(texts.takeOverSevdeskTextBlocks(actor, ["13", "11"])).rejects.toThrow("„11“: Bezeichnung fehlt.");
    expect(await bausteine()).toEqual([]);
    expect(await texts.takeOverSevdeskTextBlocks(actor, ["13"])).toEqual({ created: 1 });
  });

  it("nennt bei einer Vorlage ohne Text den fehlenden Text, auch wenn die Bezeichnung nicht passt", async () => {
    const leer = (id: string, name: string) => template(id, name, "RE", "HEAD", "0", "<p></p>");
    templates = [leer("11", ""), leer("12", "n".repeat(201)), leer("13", "Leer")];
    await perToken();
    expect((await texts.previewSevdeskTextBlocks()).map((r) => r.grund)).toEqual(["Text fehlt", "Text fehlt", "Text fehlt"]);
  });

  it("lehnt E-Mail-Vorlagen, Signaturen, Unbekanntes und Unvollständiges ab und legt dann nichts an", async () => {
    await perToken();
    for (const id of ["5", "6", "99"]) await expect(texts.takeOverSevdeskTextBlocks(actor, ["1", id])).rejects.toThrow(/nicht im Archiv/);
    await expect(texts.takeOverSevdeskTextBlocks(actor, ["1", "3"])).rejects.toThrow("„Leer“: Text fehlt");
    expect(await bausteine()).toEqual([]);
  });

  it("protokolliert die Übernahme mit der Kennung", async () => {
    await perToken();
    await texts.takeOverSevdeskTextBlocks(actor, ["1"]);
    const [entry] = await sql`select actor, new_value->>'sevdesk_id' as id from audit_log where table_name = 'text_blocks' order by seq desc limit 1`;
    expect(entry).toEqual({ actor, id: "1" });
  });
});
