import { type RenderedSheet, type RenderJob, startvorlage } from "@haben/dokumente";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Musteransicht der Layouts (#2057): eingebaute Layouts mit Beispieldaten, eigene aus der Datenbank, mit Zwischenspeicher.
 * Daten erfunden; der Renderer ist ein Stub, außer beim letzten Test, der das echte Blatt setzt.
 */

describe.skipIf(!testDatabaseUrl)("Musteransicht der Layouts (Postgres, #2057)", () => {
  let sql: Awaited<ReturnType<typeof setupTestDb>>;
  let layoutMuster: typeof import("./layout-muster.ts").layoutMuster;

  beforeAll(async () => {
    sql = await setupTestDb();
    ({ layoutMuster } = await import("./layout-muster.ts"));
    await leeren(sql)`truncate company, beleg_layouts, letterhead_profiles cascade`;
    await sql`insert into company (id, name, strasse, plz, ort)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const stub = () => {
    const auftraege: RenderJob[] = [];
    const render = vi.fn(async (job: RenderJob): Promise<RenderedSheet> => {
      auftraege.push(job);
      return { svg: "<svg />", pages: 1, width: 595, height: 842, ms: 1, missingFonts: [] };
    });
    return { auftraege, renderer: { render } };
  };

  it("setzt das Muster eines eingebauten Layouts mit der Firma als Verkäufer und merkt es sich", async () => {
    const { renderer, auftraege } = stub();
    const erstes = await layoutMuster({ kind: "eingebaut", id: "standard" }, undefined, renderer);
    expect(erstes.pages).toBe(1);
    expect(JSON.stringify(auftraege[0]!.data)).toContain("Testfirma");
    // Gleiche Angaben kommen aus dem Zwischenspeicher, ohne zweiten Render-Aufruf
    expect(await layoutMuster({ kind: "eingebaut", id: "standard" }, undefined, renderer)).toBe(erstes);
    expect(renderer.render).toHaveBeenCalledOnce();
    // Andere Optionen setzen neu
    const anders = await layoutMuster({ kind: "eingebaut", id: "standard" }, { logoSize: "s" }, renderer);
    expect(anders).not.toBe(erstes);
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });

  it("setzt das Muster eines eigenen Layouts mit dessen Renderer und merkt es sich", async () => {
    const [row] = await sql<{ id: string }[]>`
      insert into beleg_layouts (name, art, source, sha256, schema_version, packages)
      values ('Rotes Layout', 'beleg', ${startvorlage("beleg")}, 'abc', 1, '[]'::jsonb)
      returning id`;
    const { renderer, auftraege } = stub();
    const muster = await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer);
    expect(muster.pages).toBe(1);
    expect(JSON.stringify(auftraege[0]!.data)).toContain("Testfirma");
    expect(await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer)).toBe(muster);
    expect(renderer.render).toHaveBeenCalledOnce();
  });

  it("zeigt PDF-Briefpapier im Muster eingebauter und eigener Layouts als Vorschau", async () => {
    const pdf = new Uint8Array(await readFile(new URL("../stammdaten/test-fixtures/briefpapier-a4.pdf", import.meta.url)));
    const { saveBackground, removeBackground } = await import("../stammdaten/background.ts");
    const [row] = await sql<{ id: string }[]>`
      insert into beleg_layouts (name, art, source, sha256, schema_version, packages)
      values ('Briefpapierlayout', 'beleg', ${startvorlage("beleg")}, 'briefpapier', 1, '[]'::jsonb)
      returning id`;
    await saveBackground("test-user", pdf);
    try {
      const eingebaut = stub();
      await layoutMuster({ kind: "eingebaut", id: "standard" }, undefined, eingebaut.renderer);
      expect(eingebaut.auftraege[0]!.files.some((file) => file.name === "briefpapier.png")).toBe(true);

      const eigen = stub();
      await layoutMuster({ kind: "eigen", id: row!.id }, undefined, eigen.renderer);
      expect(eigen.auftraege[0]!.files.some((file) => file.name === "briefpapier.png")).toBe(true);
    } finally {
      await removeBackground("test-user");
    }
  }, 30_000);

  it("gibt einem eigenen Mahnungslayout die Mahnungsdaten", async () => {
    const [row] = await sql<{ id: string }[]>`
      insert into beleg_layouts (name, art, source, sha256, schema_version, packages)
      values ('Mahnlayout', 'mahnung', ${startvorlage("mahnung")}, 'abc', 1, '[]'::jsonb)
      returning id`;
    const { renderer, auftraege } = stub();
    await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer);
    expect(auftraege[0]!.data).toMatchObject({ title: "Mahnung", senderLine: "Testfirma · Musterstraße 1 · 93047 Regensburg" });
  });

  it("setzt ein bereits gemerktes eigenes Layout neu, wenn sein Quelltext ersetzt wurde", async () => {
    const [row] = await sql<{ id: string }[]>`
      insert into beleg_layouts (name, art, source, sha256, schema_version, packages)
      values ('Ersetzbares Layout', 'beleg', ${startvorlage("beleg")}, 'sha-alt', 1, '[]'::jsonb)
      returning id`;
    const { renderer } = stub();
    const alt = await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer);
    await sql`update beleg_layouts set sha256 = 'sha-neu' where id = ${row!.id}`;
    const neu = await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer);
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(neu).not.toBe(alt);
  });

  it("meldet ein gelöschtes Layout auch dann, wenn sein Muster schon gemerkt war", async () => {
    const [row] = await sql<{ id: string }[]>`
      insert into beleg_layouts (name, art, source, sha256, schema_version, packages)
      values ('Vergängliches Layout', 'beleg', ${startvorlage("beleg")}, 'sha-weg', 1, '[]'::jsonb)
      returning id`;
    const { renderer } = stub();
    await layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer);
    await sql`delete from beleg_layouts where id = ${row!.id}`;
    await expect(layoutMuster({ kind: "eigen", id: row!.id }, undefined, renderer)).rejects.toThrow(/gibt es nicht mehr/);
  });

  it("meldet ein gelöschtes Layout", async () => {
    await expect(layoutMuster({ kind: "eigen", id: "00000000-0000-0000-0000-000000000000" }, undefined, stub().renderer)).rejects.toThrow(/gibt es nicht mehr/);
  });

  it("setzt das echte Blatt des eingebauten Layouts mit Typst", async () => {
    const muster = await layoutMuster({ kind: "eingebaut", id: "standard" }, undefined);
    expect(muster.svg.startsWith("<svg")).toBe(true);
    expect(muster.pages).toBe(1);
  }, 120_000);
});
