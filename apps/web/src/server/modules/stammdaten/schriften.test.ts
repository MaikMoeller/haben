import { LAYOUT_PFLICHTFELDER, startvorlage } from "@haben/dokumente";
import { TESTSCHRIFT_FAMILIE, testschrift } from "@haben/dokumente/testschrift";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { schliessePdfLeser } from "../../pdf-leser.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Die eingebaute Vorlage, deren Text in der Testschrift steht */
const inTestschrift = `${startvorlage("beleg")}\n#set text(font: "${TESTSCHRIFT_FAMILIE}")\n// ${LAYOUT_PFLICHTFELDER.beleg.join(" ").replaceAll("|", " ")}\n`;

describe.skipIf(!testDatabaseUrl)("Eigene Schriften (Postgres)", () => {
  let schriften: typeof import("./schriften.ts");
  let layouts: typeof import("./layouts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    schriften = await import("./schriften.ts");
    layouts = await import("./layouts.ts");
  }, 30_000);

  afterAll(async () => {
    schliessePdfLeser();
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate custom_fonts, beleg_layouts, letterhead_profiles cascade`;
  });

  const hochladen = (data: Uint8Array, filename = "Testschrift-Regular.ttf") => schriften.saveFont(actor, { filename, data, licenseConfirmed: true });

  it("speichert Familie und Schnitt aus der Datei und hält die Datei aus dem Protokoll", async () => {
    const font = await hochladen(testschrift({ schnitt: "SemiBold" }));
    // Familie wie Typst sie findet: Name-ID 1 („… SmBld“), nicht die typografische (ID 16)
    expect(font).toMatchObject({ family: `${TESTSCHRIFT_FAMILIE} SmBld`, style: "SemiBold", embeddingRestricted: false });
    expect(await schriften.listFonts()).toEqual([expect.objectContaining({ id: font.id, filename: "Testschrift-Regular.ttf" })]);
    const [audit] = await sql`select actor, action, new_value from audit_log where table_name = 'custom_fonts' and row_id = ${font.id}`;
    expect(audit).toMatchObject({ actor, action: "INSERT" });
    expect(audit!.new_value).not.toHaveProperty("font");
    expect(audit!.new_value).toHaveProperty("sha256");
    await schriften.removeFont(actor, font.id);
    expect(await schriften.listFonts()).toEqual([]);
  });

  it("verlangt die Bestätigung der Lizenz und lehnt Doppeltes, Fremdes und zu Großes ab", async () => {
    await expect(schriften.saveFont(actor, { filename: "a.ttf", data: testschrift(), licenseConfirmed: false })).rejects.toThrow(/Lizenz/);
    await hochladen(testschrift());
    await expect(hochladen(testschrift(), "kopie.ttf")).rejects.toThrow(/schon hochgeladen/);
    await expect(hochladen(new TextEncoder().encode("wOF2" + "x".repeat(40)))).rejects.toThrow(/WOFF/);
    await expect(hochladen(new Uint8Array(schriften.MAX_FONT_BYTES + 1))).rejects.toThrow(/5 MB/);
    expect(await schriften.listFonts()).toHaveLength(1);
  });

  it("nimmt eine Schrift mit eingeschränktem Einbetten an und merkt es sich, eine mit Verbot nicht", async () => {
    expect((await hochladen(testschrift({ fsType: 0x0200 }))).embeddingRestricted).toBe(true);
    expect((await schriften.listFonts())[0]!.embeddingRestricted).toBe(true);
    await expect(hochladen(testschrift({ fsType: 0x0002, schnitt: "Italic" }))).rejects.toThrow(/verbietet/);
    expect(await schriften.listFonts()).toHaveLength(1);
  });

  it("nennt beim Hochladen eines Layouts die fehlende Schrift und setzt mit ihr, sobald sie da ist", async () => {
    const angelegt = await layouts.createLayout(actor, { name: "Hausschrift", art: "beleg", source: inTestschrift });
    expect(angelegt).toMatchObject({ missingFonts: [TESTSCHRIFT_FAMILIE.toLowerCase()] });
    const id = (angelegt as { id: string }).id;
    await hochladen(testschrift());
    expect(await layouts.replaceLayoutSource(actor, id, inTestschrift)).toEqual({ ok: true, missingFonts: [] });
  }, 60_000);

  it("nennt vor dem Löschen einer, mehrerer oder aller Schriften die Layouts, die die Familie dann nicht mehr fänden", async () => {
    const regular = await hochladen(testschrift());
    await layouts.createLayout(actor, { name: "Hausschrift", art: "beleg", source: inTestschrift });
    await layouts.createLayout(actor, {
      name: "Ohne",
      art: "beleg",
      source: startvorlage("beleg") + `\n// ${LAYOUT_PFLICHTFELDER.beleg.join(" ").replaceAll("|", " ")}\n`,
    });
    expect(await schriften.layoutsNeedingFonts([regular.id])).toEqual(["Hausschrift"]);
    // Bleibt ein anderer Schnitt der Familie, findet Typst sie weiter
    await hochladen(testschrift({ schnitt: "Italic" }), "Testschrift-Italic.ttf");
    const italic = (await schriften.listFonts()).find((font) => font.style === "Italic")!;
    expect(await schriften.layoutsNeedingFonts([regular.id])).toEqual([]);
    // Ohne beide Schnitte oder ohne alle fehlt die Familie wieder
    expect(await schriften.layoutsNeedingFonts([regular.id, italic.id])).toEqual(["Hausschrift"]);
    expect(await schriften.layoutsNeedingFonts("alle")).toEqual(["Hausschrift"]);
    await schriften.removeAllFonts(actor);
    expect(await schriften.listFonts()).toEqual([]);
    expect(
      await sql`select count(*)::int as n from audit_log where table_name = 'custom_fonts' and action = 'DELETE' and row_id in (${regular.id}, ${italic.id})`,
    ).toEqual([{ n: 2 }]);
  }, 60_000);

  it("setzt ein Layout auch als PDF mit einer Schrift, die das Hochladen angenommen hat (Einbettungsverbot, fsType 2)", async () => {
    // Die Vorschau (SVG) setzt mit ihr; das PDF/A-3b beim Festschreiben darf an der angenommenen Schrift nicht scheitern
    const angenommen = await hochladen(testschrift({ fsType: 0x0002 })).then(
      () => true,
      () => false,
    );
    if (angenommen)
      await expect(
        layouts.createLayout(actor, { name: "Hausschrift", art: "beleg", source: `${inTestschrift}Text in der Hausschrift\n` }),
      ).resolves.toMatchObject({ missingFonts: [] });
  }, 60_000);

  it("lehnt die Schrift nach der 20. Datei ab", async () => {
    // Verschiedene Dateien: fsType in den reservierten Bits 4 bis 7 und 10 bis 15 ändert nur den SHA-256
    for (let i = 0; i < schriften.MAX_FONTS; i++) await hochladen(testschrift({ fsType: (i % 16) * 0x10 + Math.floor(i / 16) * 0x400 }), `s${i}.ttf`);
    await expect(hochladen(testschrift({ fsType: 0xfc00 }), "zu-viel.ttf")).rejects.toThrow(/höchstens 20 Schriftdateien/);
    expect(await schriften.listFonts()).toHaveLength(schriften.MAX_FONTS);
  }, 60_000);

  it("lehnt die Schrift ab, mit der alle zusammen mehr als 50 MB wären", async () => {
    // Nullen hinter den Tabellen stören den Parser nicht; zehn Dateien knapp unter 5 MB sind fast 50 MB
    const gross = (i: number) => {
      const kern = testschrift({ fsType: i * 0x10 });
      const datei = new Uint8Array(schriften.MAX_FONT_BYTES - 1024);
      datei.set(kern);
      return datei;
    };
    for (let i = 0; i < 10; i++) await hochladen(gross(i), `g${i}.ttf`);
    await expect(hochladen(gross(10), "zu-gross.ttf")).rejects.toThrow(/zusammen dürfen höchstens 50 MB/);
    expect(await schriften.listFonts()).toHaveLength(10);
  }, 120_000);

  it("hält die 50 MB auch bei zwei Schriften gleichzeitig", async () => {
    const gross = (i: number) => {
      const datei = new Uint8Array(schriften.MAX_FONT_BYTES - 1024);
      datei.set(testschrift({ fsType: i * 0x10 }));
      return datei;
    };
    for (let i = 0; i < 9; i++) await hochladen(gross(i), `g${i}.ttf`);
    const ergebnisse = await Promise.allSettled([hochladen(gross(9), "a.ttf"), hochladen(gross(10), "b.ttf")]);
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await schriften.listFonts()).toHaveLength(10);
  }, 120_000);
});
