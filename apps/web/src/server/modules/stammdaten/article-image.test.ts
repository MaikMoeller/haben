import { ARTIKELBILD_BYTES } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { TEST_JPEG, TEST_JPEG_CMYK, testPng } from "../../test-bilder.ts";

const GRUEN = testPng(40, 30);
const ROT = testPng(40, 30, [200, 30, 30]);

describe("Bild eines Artikels prüfen (#3342)", () => {
  const pruefen = async (bytes: Uint8Array) => (await import("./article-image.ts")).checkArticleImage(bytes);

  it("nimmt PNG und JPEG bis 800 Pixel je Seite, auch im Hochformat", async () => {
    for (const bild of [GRUEN, TEST_JPEG, testPng(800, 1), testPng(1, 800)]) await expect(pruefen(bild)).resolves.toBeUndefined();
  });

  it.each([
    ["leer", new Uint8Array(), "Die Datei ist leer."],
    ["zu groß", new Uint8Array([...GRUEN, ...new Uint8Array(ARTIKELBILD_BYTES)]), "Das Bild darf höchstens 512 KB groß sein."],
    ["SVG", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), "Als Artikelbild gehen PNG und JPEG."],
    ["PDF", new TextEncoder().encode("%PDF-1.7 …"), "Als Artikelbild gehen PNG und JPEG."],
    ["zu breit", testPng(801, 1), "Das Bild darf höchstens 800 Pixel breit und hoch sein."],
    ["zu hoch", testPng(1, 801), "Das Bild darf höchstens 800 Pixel breit und hoch sein."],
    ["CMYK", TEST_JPEG_CMYK, "Das Bild lässt sich nicht in ein PDF einbetten. Speichere es als PNG oder als JPEG in RGB."],
    ["abgeschnitten", GRUEN.slice(0, 60), "Das Bild lässt sich nicht in ein PDF einbetten. Speichere es als PNG oder als JPEG in RGB."],
    ["ohne lesbare Größe", TEST_JPEG.slice(0, 12), "Das Bild ist beschädigt."],
  ])("lehnt ab: %s", async (_fall, bytes, meldung) => {
    await expect(pruefen(bytes)).rejects.toThrow(meldung);
  });
});

describe.skipIf(!testDatabaseUrl)("Bild eines Artikels (Postgres)", () => {
  let articles: typeof import("./articles.ts");
  let bilder: typeof import("./article-image.ts");
  let storage: typeof import("../../storage.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const artikel = { description: "Switch 24 Port", unit: "Stk.", unitPrice: 19_900, taxRate: 1900 as const };

  beforeAll(async () => {
    sql = await setupTestDb();
    [articles, bilder, storage] = await Promise.all([import("./articles.ts"), import("./article-image.ts"), import("../../storage.ts")]);
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate quote_lines, quotes, article_discounts, articles cascade`;
  });

  const bild = async (id: string) => (await articles.getArticle(id))!.imageSha256;
  const liegt = async (sha256: string) =>
    storage.loadFile(sha256).then(
      () => true,
      () => false,
    );

  it("hochladen, ersetzen und löschen; die alte Datei geht mit", async () => {
    const { id } = await articles.createArticle(actor, artikel, [], GRUEN);
    const gruen = (await bild(id))!;
    expect(new Uint8Array(await storage.loadFile(gruen))).toEqual(GRUEN);

    await articles.updateArticle(actor, id, artikel, undefined, ROT);
    const rot = (await bild(id))!;
    expect(rot).not.toBe(gruen);
    expect([await liegt(gruen), await liegt(rot)]).toEqual([false, true]);

    await articles.updateArticle(actor, id, artikel, undefined, null);
    expect(await bild(id)).toBeNull();
    expect(await liegt(rot)).toBe(false);
  });

  it("bleibt beim Speichern ohne neues Bild, über PATCH und CSV", async () => {
    const { withActor } = await import("../../db/actor.ts");
    const { id } = await articles.createArticle(actor, artikel, [], GRUEN);
    const vorher = await bild(id);
    await articles.updateArticle(actor, id, { ...artikel, note: "neu" });
    await articles.patchArticle(actor, id, { unitPrice: 20_000 });
    // Der CSV-Import ändert vorhandene Artikel hierüber
    await withActor(actor, (tx) => articles.updateImportedArticle(tx, id, { unitPrice: 21_000 }));
    expect(await articles.getArticle(id)).toMatchObject({ imageSha256: vorher, unitPrice: 21_000 });
    expect(await liegt(vorher!)).toBe(true);
  });

  it("dieselbe Datei noch einmal hochgeladen bleibt liegen, ebenso das Bild eines zweiten Artikels", async () => {
    const { id } = await articles.createArticle(actor, artikel, [], GRUEN);
    const zweiter = await articles.createArticle(actor, { ...artikel, description: "Switch 48 Port" }, [], GRUEN);
    const sha256 = (await bild(id))!;
    await articles.updateArticle(actor, id, artikel, undefined, GRUEN);
    await articles.updateArticle(actor, id, artikel, undefined, null);
    expect(await bild(zweiter.id)).toBe(sha256);
    expect(await liegt(sha256)).toBe(true);
  });

  it("ein abgelehntes Bild ändert den Artikel nicht", async () => {
    const { id } = await articles.createArticle(actor, artikel, [], GRUEN);
    const vorher = await articles.getArticle(id);
    await expect(articles.updateArticle(actor, id, { ...artikel, note: "neu" }, undefined, TEST_JPEG_CMYK)).rejects.toThrow("nicht in ein PDF einbetten");
    expect(await articles.getArticle(id)).toEqual(vorher);
  });

  it("scheitert das Speichern, bleibt das alte Bild", async () => {
    const { id } = await articles.createArticle(actor, artikel, [], GRUEN);
    const vorher = (await bild(id))!;
    await expect(articles.updateArticle(actor, id, { ...artikel, unit: "Fuder" }, undefined, ROT)).rejects.toThrow();
    expect(await bild(id)).toBe(vorher);
    expect(await liegt(vorher)).toBe(true);
  });

  it("steht mit einem Eintrag im Audit-Log", async () => {
    const { id } = await articles.createArticle(actor, artikel);
    await articles.updateArticle(actor, id, artikel, undefined, GRUEN);
    const log =
      await sql`select action, new_value ->> 'image_sha256' as bild from audit_log where table_name = 'articles' and new_value ->> 'id' = ${id} order by seq`;
    expect(log).toEqual([
      { action: "INSERT", bild: null },
      { action: "UPDATE", bild: await bild(id) },
    ]);
  });

  it("liefert nur Bilder aus, die an einem Artikel oder einer Angebotsposition stehen", async () => {
    const { id } = await articles.createArticle(actor, artikel, [], TEST_JPEG);
    const sha256 = (await bild(id))!;
    const datei = await bilder.loadArticleImage(sha256);
    expect(datei).toMatchObject({ mimeType: "image/jpeg", filename: "artikelbild.jpg" });
    expect(new Uint8Array(datei!.bytes)).toEqual(TEST_JPEG);
    const fremd = await storage.storeFile(GRUEN);
    expect(await bilder.loadArticleImage(fremd)).toBeNull();
    expect(await bilder.loadArticleImage("../../etc/passwd")).toBeNull();
    expect(await bilder.loadArticleImage(`${sha256.slice(0, -1)}\0`)).toBeNull();
  });
});
