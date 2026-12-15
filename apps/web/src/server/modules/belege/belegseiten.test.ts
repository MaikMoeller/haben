import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, assert, beforeAll, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import type { ArchivSeitenquelle } from "../../../lib/belegseiten.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: vi.fn(async () => ({ id: "inhaber", role: "inhaber" })) }));

/* Seiten eines Belegs aus der Ablage für die Vorschau (#2155). Alle Daten sind erfunden. */

const PNG = [0x89, 0x50, 0x4e, 0x47];

interface Prozess {
  pid: number;
  eltern: number;
  befehl: string;
}

/** Aus /proc/<pid>: hinter dem Namen in Klammern stehen Zustand und Elternprozess (proc_pid_stat(5)) */
function ausProc(pid: string): Prozess | null {
  try {
    const nachName = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1) ?? "";
    // Ein beendeter Prozess hat keine Befehlszeile mehr
    return { pid: Number(pid), eltern: Number(nachName.split(" ")[1]), befehl: readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ") };
  } catch {
    // Zwischen Auflisten und Lesen beendet
    return null;
  }
}

function ausPs(zeile: string): Prozess | null {
  const [, pid, eltern, befehl] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(zeile) ?? [];
  return befehl === undefined ? null : { pid: Number(pid), eltern: Number(eltern), befehl };
}

/** Kindprozesse dieses Testprozesses, die für die Vorschau PDFs lesen. ps fehlt im Dev-Container, /proc auf dem Mac */
function pdfProzesse(): number[] {
  const alle = existsSync("/proc/self/stat")
    ? readdirSync("/proc")
        .filter((name) => /^\d+$/.test(name))
        .map(ausProc)
    : execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n").map(ausPs);
  return alle.filter((prozess) => prozess?.eltern === process.pid && /pdf.*worker/.test(prozess.befehl)).map((prozess) => prozess?.pid ?? 0);
}

describe.skipIf(!testDatabaseUrl)("Seiten eines Belegs aus der Ablage (Postgres, #2155)", () => {
  let documents: typeof import("./documents.ts");
  let belege: typeof import("./belegseiten.ts") & typeof import("./fundstellen.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    belege = { ...(await import("./belegseiten.ts")), ...(await import("./fundstellen.ts")) };
    await leeren(sql)`truncate journal_lines, journal_entries, document_splits, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("zeigt die Seiten eines PDF-Belegs; ein Bild oder ein unbekannter Beleg hat keine", async () => {
    const pdf = await documents.uploadDocument(actor, { bytes: textPdf(["Nordlicht Hosting\nRechnung NL-900123"]), filename: "nordlicht.pdf" });
    const jpeg = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 7, 7, 95]),
      filename: "quittung.jpg",
    });
    expect(await belege.belegSeitenAngaben(actor, pdf.id)).toMatchObject({ ok: true, seiten: 1 });
    const bild = await belege.belegSeitenbild(actor, pdf.id, 1, 600);
    assert(bild && bild !== "ausgelastet");
    expect([...bild.bytes.slice(0, 4)]).toEqual(PNG);
    const text = await belege.belegSeitentext(actor, pdf.id, 1);
    assert(text && text !== "ausgelastet");
    expect(text.lines.at(-1)?.words.map((wort) => wort.text)).toEqual(["Rechnung", "NL-900123"]);

    const unbekannt = "00000000-0000-4000-8000-000000000000";
    for (const id of [jpeg.id, unbekannt]) {
      expect(await belege.belegSeitenAngaben(actor, id)).toBeNull();
      expect(await belege.belegSeitenbild(actor, id, 1, 600)).toBeNull();
      expect(await belege.belegSeitentext(actor, id, 1)).toBeNull();
    }
  }, 30_000);

  it("liefert Archivseiten, ihren Text und die Suche nur dem Inhaber und trennt ihre Datei-IDs von der Ablage (#2597)", async () => {
    const { storeFile } = await import("../../storage.ts");
    const { Route } = await import("../../../routes/api/belegseite/$id.$nr.ts");
    const { pruefeZugriff } = await import("../../rollen.ts");
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"id" | "nr">) => Promise<Response> } };
    const archivPdf = textPdf(["Archivdatei 2597"]);
    const sha = await storeFile(archivPdf);
    const ablage = await documents.uploadDocument(actor, { bytes: archivPdf, filename: "ablage-2597.pdf" });
    const [lauf] = await sql`insert into lexoffice_imports (status, progress) values ('fertig', '{}') returning id`;
    assert(lauf);
    const [beleg] = await sql`insert into lexoffice_vouchers
      (lexoffice_id, import_id, type, direction, date, status, net, tax, gross, taxes, categories, raw)
      values ('test-2597', ${lauf.id}, 'voucher', 'ausgabe', '2026-01-08', 'übernommen', 300, 0, 300, '[]', '[]', '{}') returning id`;
    const [auftrag] = await sql`insert into legacy_order_documents
      (external_id, import_id, kind, number, date, status, contact_name, currency, raw)
      values ('test-2597', ${lauf.id}, 'AN', 'AN-2597', '2026-01-08', 'angenommen', 'Muster', 'EUR', '{}') returning id`;
    assert(beleg && auftrag);
    const [belegdatei] = await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${beleg.id}, 'pdf', 'beleg.pdf', 'application/pdf', ${sha}, ${archivPdf.byteLength}) returning id`;
    const [auftragsdatei] = await sql`insert into legacy_order_files (order_id, filename, mime_type, sha256, size, origin)
      values (${auftrag.id}, 'auftrag.pdf', 'application/pdf', ${sha}, ${archivPdf.byteLength}, 'import') returning id`;
    assert(belegdatei && auftragsdatei);
    const abruf = (id: string, archiv?: string) =>
      handlers.GET({
        request: new Request(`http://localhost/api/belegseite/${id}/1${archiv === undefined ? "" : `?archiv=${archiv}`}`),
        params: { id, nr: "1" },
      });

    const dateien = [
      ["altbeleg", belegdatei.id],
      ["auftrag", auftragsdatei.id],
    ] as const satisfies readonly [ArchivSeitenquelle, string][];
    for (const [quelle, id] of dateien) {
      const alsInhaber = { quelle, rolle: "inhaber" } as const;
      const alsBeratung = { quelle, rolle: "steuerberatung" } as const;
      await expect(belege.belegSeitenAngaben(actor, id, alsInhaber)).resolves.toMatchObject({ ok: true, seiten: 1 });
      const antwort = await abruf(id, quelle);
      expect(antwort.status).toBe(200);
      expect(antwort.headers.get("content-type")).toBe("image/png");
      expect([...new Uint8Array(await antwort.arrayBuffer()).slice(0, 4)]).toEqual(PNG);
      const text = await belege.belegSeitentext(actor, id, 1, alsInhaber);
      assert(text && text !== "ausgelastet");
      expect(text.lines[0]?.words.map((wort) => wort.text)).toEqual(["Archivdatei", "2597"]);
      const treffer = await belege.belegSuche(actor, id, "Archivdatei", alsInhaber);
      assert(treffer && treffer !== "ausgelastet");
      expect(treffer.hits.map((hit) => hit.page)).toEqual([1]);

      // Auch bei warmer Vorschau entscheidet die Rolle vor dem Zugriff auf die Prüfsumme.
      await expect(belege.belegSeitenAngaben(actor, id, alsBeratung)).resolves.toBeNull();
      await expect(belege.belegSeitentext(actor, id, 1, alsBeratung)).resolves.toBeNull();
      await expect(belege.belegSuche(actor, id, "Archivdatei", alsBeratung)).resolves.toBeNull();
      vi.mocked(pruefeZugriff).mockResolvedValueOnce({ id: "beratung", role: "steuerberatung" } as Awaited<ReturnType<typeof pruefeZugriff>>);
      expect((await abruf(id, quelle)).status).toBe(404);
      vi.mocked(pruefeZugriff).mockResolvedValueOnce(new Response(null, { status: 401 }));
      expect((await abruf(id, quelle)).status).toBe(401);

      expect((await abruf(ablage.id, quelle)).status).toBe(404);
      expect((await abruf(id)).status).toBe(404);
      await expect(belege.belegSeitentext(actor, ablage.id, 1, alsInhaber)).resolves.toBeNull();
      await expect(belege.belegSeitentext(actor, id, 1)).resolves.toBeNull();
      await expect(belege.belegSuche(actor, ablage.id, "Archivdatei", alsInhaber)).resolves.toBeNull();
      await expect(belege.belegSuche(actor, id, "Archivdatei")).resolves.toBeNull();
    }
    expect((await abruf(ablage.id, "unbekannt")).status).toBe(404);
    expect((await abruf(ablage.id)).status).toBe(200);
  }, 30_000);

  it("findet die Werte des Belegs in seinem PDF und meldet einen ausgelesenen, der dort nicht steht (#2028)", async () => {
    const pdf = await documents.uploadDocument(actor, {
      bytes: textPdf(["Kontor Nord\nRechnung Nr. KN-4711      vom 30.09.2025\n\nRechnungsbetrag 40,27 EUR"]),
      filename: "kontor.pdf",
    });
    await sql`update documents set extracted_by = 'ki', invoice_number = 'KN-4711', document_date = '2025-09-30', due_date = '2025-10-15', stated_gross = 4027 where id = ${pdf.id}`;
    const seiten = await import("./belegseiten.ts");
    using angaben = vi.spyOn(seiten, "belegSeitenAngaben").mockResolvedValueOnce({ ok: false, grund: "ausgelastet" });
    await expect(belege.belegFundstellen(actor, pdf.id)).resolves.toBe("ausgelastet");
    expect(angaben).toHaveBeenCalledWith(actor, pdf.id);
    using text = vi.spyOn(seiten, "belegSeitentext").mockResolvedValueOnce("ausgelastet");
    await expect(belege.belegFundstellen(actor, pdf.id)).resolves.toBe("ausgelastet");
    expect(text).toHaveBeenCalledWith(actor, pdf.id, 1);
    const fund = await belege.belegFundstellen(actor, pdf.id);
    assert(fund && fund !== "ausgelastet");
    expect(fund?.gefunden.map((f) => [f.nr, f.feld, f.seite])).toEqual([
      [1, "invoiceNumber", 1],
      [2, "documentDate", 1],
      [3, "gesamt", 1],
    ]);
    // Die Box liegt auf der Zeile des Werts: textPdf setzt Zeile n bei 780 − 14 · n Punkt über dem Fuß einer 842 Punkt hohen Seite
    const nummer = fund?.gefunden[0]?.box;
    expect(nummer?.y).toBeGreaterThan((842 - 780) / 842);
    expect(nummer?.y).toBeLessThan((842 - 766 + 2) / 842);
    expect(fund?.nichtGefunden).toEqual([]);
    // Fällig am ist nicht ausgelesen worden, also kein Hinweis; eine falsch gelesene Nummer schon
    await sql`update documents set invoice_number = 'KN-4717' where id = ${pdf.id}`;
    const neu = await belege.belegFundstellen(actor, pdf.id);
    assert(neu && neu !== "ausgelastet");
    expect(neu.nichtGefunden.map((f) => f.feld)).toEqual(["invoiceNumber"]);
  }, 30_000);

  it("meldet bei Reverse Charge die selbst geschuldete Steuer nicht als fehlend und sucht Positionen netto (#2028)", async () => {
    const pdf = await documents.uploadDocument(actor, {
      bytes: textPdf(["Cloudwerk B.V.\nInvoice KN-4712      30.09.2025\nNet 1.000,00 EUR\nReverse charge\nTotal 1.000,00 EUR"]),
      filename: "cloudwerk.pdf",
    });
    await sql`update documents set extracted_by = 'ki', reverse_charge = 'eu', invoice_number = 'KN-4712', document_date = '2025-09-30',
      net = 100000, tax = 19000, gross = 100000, stated_gross = 100000 where id = ${pdf.id}`;
    await sql`insert into document_amounts (document_id, tax_rate, net, tax) values (${pdf.id}, 1900, 100000, 19000)`;
    await sql`insert into document_splits (document_id, position, tax_rate, net, tax) values (${pdf.id}, 1, 1900, 100000, 19000)`;
    const fund = await belege.belegFundstellen(actor, pdf.id);
    assert(fund && fund !== "ausgelastet");
    expect(fund?.gefunden.find((f) => f.feld === "position-1")?.wert).toBe("1.000,00");
    expect(fund?.gefunden.map((f) => f.feld)).toContain("gesamt");
    expect(fund?.nichtGefunden).toEqual([]);
  }, 30_000);

  it("meldet ausgelesene Steuer und Gesamt aus extraction.lautBeleg als fehlend, abweichende nicht (#2028)", async () => {
    const pdf = await documents.uploadDocument(actor, {
      bytes: textPdf(["Kontor Nord\nRechnung Nr. KN-4713      vom 30.09.2025\n\nRechnungsbetrag 40,27 EUR"]),
      filename: "kontor-laut-beleg.pdf",
    });
    const extraction = { lautBeleg: { gesamt: 9999, steuer: { "1900": 777 } } };
    await sql`update documents set extracted_by = 'ki', extraction = ${JSON.stringify(extraction)}::jsonb, invoice_number = 'KN-4713', document_date = '2025-09-30',
      net = 4090, tax = 777, gross = 4867, stated_gross = 9999 where id = ${pdf.id}`;
    await sql`insert into document_amounts (document_id, tax_rate, net, tax) values (${pdf.id}, 1900, 4090, 777)`;
    const neu = await belege.belegFundstellen(actor, pdf.id);
    assert(neu && neu !== "ausgelastet");
    expect(neu.nichtGefunden.map((f) => f.feld)).toEqual(["steuer-1900", "gesamt"]);
  }, 30_000);

  it("liefert eine Seite über /api/belegseite als Bild, das der Browser nicht speichert; was es nicht gibt, ist nicht gefunden", async () => {
    const { Route } = await import("../../../routes/api/belegseite/$id.$nr.ts");
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"id" | "nr">) => Promise<Response> } };
    const pdf = await documents.uploadDocument(actor, { bytes: textPdf(["Seite eins", "Seite zwei"]), filename: "zwei-seiten.pdf" });
    const scan = await documents.uploadDocument(actor, { bytes: scanPdf(), filename: "scan.pdf" });
    const abruf = (nr: string, breite?: string, id = pdf.id) =>
      handlers.GET({
        request: new Request(`http://localhost/api/belegseite/${id}/${nr}${breite === undefined ? "" : `?breite=${breite}`}`),
        params: { id, nr },
      });

    const seite = await abruf("2", "1000");
    expect(seite.status).toBe(200);
    expect(Object.fromEntries(seite.headers)).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    });
    expect([...new Uint8Array(await seite.arrayBuffer()).slice(0, 4)]).toEqual(PNG);
    // Ohne Angabe die kleinste Breite
    expect((await abruf("1")).status).toBe(200);
    // Ein Scan kommt als JPEG und sagt das auch: Der Browser rät den Typ nicht (nosniff)
    const gescannt = await abruf("1", "600", scan.id);
    expect(gescannt.headers.get("content-type")).toBe("image/jpeg");
    expect([...new Uint8Array(await gescannt.arrayBuffer()).slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

    using bild = vi.spyOn(await import("./index.ts"), "belegSeitenbild").mockResolvedValueOnce("ausgelastet");
    const voll = await abruf("1", "600");
    expect(voll.status).toBe(429);
    expect(voll.headers.get("Cache-Control")).toContain("no-store");
    expect(bild).toHaveBeenCalledWith("inhaber", pdf.id, 1, 600, undefined);
    const gibtEsNicht = [
      ["3", "600"],
      ["0", "600"],
      ["1,5", "600"],
      ["1", "2401"],
      ["1", "0"],
      ["1", "breit"],
    ] as const;
    for (const [nr, breite] of gibtEsNicht) expect((await abruf(nr, breite)).status, `Seite ${nr}, Breite ${breite}`).toBe(404);
    expect((await abruf("1", "600", "keine-uuid")).status).toBe(404);
  }, 30_000);

  it("sucht im ganzen PDF eines Belegs, die Lagen in Punkt (sucheImBeleg)", async () => {
    const pdf = await documents.uploadDocument(actor, { bytes: textPdf(["Rechnung 4711\nSumme 119,00 EUR", "Summe Seite zwei"]), filename: "suche.pdf" });
    const treffer = await belege.belegSuche(actor, pdf.id, "summe");
    assert(treffer && treffer !== "ausgelastet");
    expect(treffer.hits.map((hit) => hit.page)).toEqual([1, 2]);
    expect(treffer.hits[0]?.boxes[0]?.x).toBeCloseTo(50, 0);
    expect(treffer.truncated).toBe(false);
  }, 30_000);

  it("Angriff: Die Suche gibt für ein Bild oder einen unbekannten Beleg nichts heraus und nimmt weder überlangen Text noch einen Pfad", async () => {
    const pdf = await documents.uploadDocument(actor, { bytes: textPdf(["Geheimer Vermerk 0815"]), filename: "geheim.pdf" });
    const bild = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 7, 7, 96]),
      filename: "foto.jpg",
    });
    // Haben trennt Belege nicht nach Nutzern: Ein fremder Beleg ist einer, den es hier nicht gibt. Die Rechte prüft
    // readMiddleware vor dem Aufruf (rollen.test.ts, STEUERBERATUNG_LIEST)
    for (const id of ["00000000-0000-4000-8000-000000000000", bild.id]) expect(await belege.belegSuche(actor, id, "Vermerk"), id).toBeNull();
    // Mehr als 256 Zeichen nimmt der Leser nicht; ohne Text gibt es nichts zu suchen, ohne UUID keinen Beleg
    const { sucheImBelegSchema } = await import("../../functions/belegseiten.ts");
    expect(sucheImBelegSchema.safeParse({ id: pdf.id, text: "a".repeat(256) }).success).toBe(true);
    for (const eingabe of [{ id: pdf.id, text: "a".repeat(257) }, { id: pdf.id, text: "" }, { id: pdf.id }, { id: "../beleg/x", text: "Vermerk" }]) {
      expect(sucheImBelegSchema.safeParse(eingabe).success, JSON.stringify(eingabe).slice(0, 60)).toBe(false);
    }
  }, 30_000);

  it("beendet beim Herunterfahren den Prozess, der PDFs liest: Laufende und wartende Seiten hielten den Server sonst am Leben", async () => {
    const pdf = await documents.uploadDocument(actor, { bytes: textPdf(["Herunterfahren 4711"]), filename: "herunterfahren.pdf" });
    expect(await belege.belegSeitenAngaben(actor, pdf.id)).toMatchObject({ ok: true, seiten: 1 });
    expect(pdfProzesse()).toHaveLength(1);

    // Im Build bringt das Bundle der Nitro-Plugins eine eigene Kopie der Module mit (wie bei db/index.ts)
    vi.resetModules();
    const { default: plugin } = await import("../../plugins/belegseiten.ts");
    const beimSchliessen: (() => unknown)[] = [];
    plugin({ hooks: { hook: (name: string, hook: () => unknown) => name === "close" && beimSchliessen.push(hook) } } as never);
    for (const hook of beimSchliessen) await hook();

    await expect.poll(pdfProzesse, { timeout: 5000 }).toEqual([]);
  }, 30_000);
});
