import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

// Keine KI-Auslesung im Test
vi.mock("../belege/extraction.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../belege/extraction.ts")>()),
  extractionAvailable: () => false,
}));

/*
 * Jahresarchiv und Vorlagegrundlagen (#3298): belege.csv nennt den wirksamen Zustand („abgelegt“, „in Vorlage übernommen“)
 * und die Spalten „Abgelegt am“/„Abgelegt Grund“; ein offener Beleg bleibt „neu“. Alle Daten sind erfunden.
 */

const text = (bytes: Uint8Array | undefined) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

describe.skipIf(!testDatabaseUrl)("Jahresarchiv mit Vorlagegrundlagen (Postgres, #3298)", () => {
  let sql: postgres.Sql;
  let kopf: string[];
  let rows: Record<string, string>[];
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    const documents = await import("../belege/documents.ts");
    const exporter = await import("./export.ts");

    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03')`;

    const upload = async (endung: string, supplier: string, number: string, date: string) => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, endung.charCodeAt(0), 1, 2, 3, 0xff, 0xd9]);
      const { id } = await documents.uploadDocument(actor, { bytes, filename: `${endung}.jpg` });
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          supplierName: supplier,
          supplierUstId: "",
          invoiceNumber: number,
          documentDate: date,
          dueDate: null,
          category: "buero",
          payment: "bank",
          note: "",
          amounts: [{ taxRate: 1900, net: 1000, tax: 190 }],
        }),
      );
      return id;
    };

    const abgelegt = await upload("a", "Abgelegt AG", "A-1", "2026-09-15");
    await sql`update documents set abgelegt_am = '2026-09-20T10:00:00Z', abgelegt_grund = 'kein_buchungsbeleg: Abschlagsplan' where id = ${abgelegt}`;

    const vorlage = await upload("b", "Vorlage GmbH", "V-1", "2026-09-16");
    const [vorlageZeile] = await sql`select sha256 from documents where id = ${vorlage}`;
    await sql`insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values ('Wasser', 'Nordlicht', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', ${vorlageZeile!.sha256 as string}, 'vertrag.pdf', 'application/pdf', 100)`;
    const hinweis = { rechnungsnummer: "", vertragsnummer: [], kuenftigeForderung: false, abschlagszahlung: false, keinBeleg: true };
    await sql`update documents set extracted_by = 'ki', extraction_status = 'fertig', extraction = ${JSON.stringify(hinweis)}::jsonb where id = ${vorlage}`;

    await upload("c", "Offen GmbH", "O-1", "2026-09-17");

    const chunks: Uint8Array[] = [];
    for await (const chunk of exporter.exportYear(2026, new Date("2026-10-02T10:00:00Z"))) chunks.push(chunk);
    const csv = text(unzipSync(Buffer.concat(chunks))["belege/belege.csv"])
      .split("\r\n")
      .filter(Boolean);
    kopf = csv[0]!.split(";");
    rows = csv.slice(1).map((line) => Object.fromEntries(line.split(";").map((cell, i) => [kopf[i]!, cell])));
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const zeile = (lieferant: string) => rows.find((r) => r.Lieferant === lieferant)!;

  it("belege.csv endet mit den Spalten „Abgelegt am“ und „Abgelegt Grund“", () => {
    expect(kopf.slice(-3)).toEqual(["ID", "Abgelegt am", "Abgelegt Grund"]);
  });

  it("schreibt bei Abgelegt den wirksamen Zustand, den Zeitpunkt und den Grund", () => {
    expect(zeile("Abgelegt AG")).toMatchObject({
      Status: "abgelegt",
      "Abgelegt am": "2026-09-20T10:00:00.000Z",
      "Abgelegt Grund": "kein_buchungsbeleg: Abschlagsplan",
    });
  });

  it("schreibt bei In Vorlage übernommen den Zustand ohne Abgelegt-Spalten; ein offener Beleg bleibt neu", () => {
    expect(zeile("Vorlage GmbH")).toMatchObject({ Status: "in_vorlage", "Abgelegt am": "", "Abgelegt Grund": "" });
    expect(zeile("Offen GmbH")).toMatchObject({ Status: "neu", "Abgelegt am": "", "Abgelegt Grund": "" });
  });
});
