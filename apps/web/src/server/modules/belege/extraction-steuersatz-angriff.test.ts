import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { Extraction } from "./extraction.ts";
import { parseExtraction } from "./extraction-openai.ts";
import { extractionSchema, toFields } from "./extraction-schema.ts";

/*
 * Angriffstests zu #2805 (Skill sicherheit-pruefen): Die Antwort des KI-Dienstes und damit der Inhalt fremder Belege
 * bestimmen das Feld „steuersatz“. Es ist freier Text, seit Haben jeden ausgewiesenen Satz übernimmt.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

const basis: Extraction = {
  lieferant: "Musterhandel",
  lieferantUstId: null,
  empfaenger: null,
  empfaengerUstId: null,
  rechnungsnummer: "R-1",
  belegdatum: "2026-09-30",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  betraege: [],
  brutto: null,
  kategorie: "wareneinkauf",
  hinweis: null,
};

const zeile = (steuersatz: string, netto = "100.00", steuer = "19.00") => ({ steuersatz, netto, steuer, vorzeichen: "plus" }) as Extraction["betraege"][number];
const position = (steuersatz: string) => ({ beschreibung: "Ware", steuersatz, netto: "100.00" }) as NonNullable<Extraction["positionen"]>[number];
const felder = (teil: Partial<Extraction>) => toFields(extractionSchema.parse({ ...basis, ...teil }));

/** Zwischen zwei Zeichen, sonst schneidet trim() die Leerzeichen vorher weg */
const LANG = `1${" ".repeat(100_000)}1`;
const dauer = (lauf: () => unknown) => {
  const start = performance.now();
  lauf();
  return performance.now() - start;
};

describe("Angriff: sehr langer Text als Steuersatz (#2805)", () => {
  it("in den Beträgen: die Umwandlung in Belegfelder bleibt unter 1 s", () => {
    expect(dauer(() => felder({ betraege: [zeile(LANG)] }))).toBeLessThan(1000);
  }, 120_000);

  it("in den Belegzeilen: die Umwandlung bleibt unter 1 s", () => {
    expect(dauer(() => felder({ betraege: [zeile("19")], positionen: [position(LANG)] }))).toBeLessThan(1000);
  }, 120_000);

  it("Weg über einen OpenAI-kompatiblen Dienst: Antwort lesen und umwandeln bleibt unter 1 s", () => {
    const antwort = JSON.stringify({ ...basis, betraege: [zeile(LANG)] });
    expect(dauer(() => toFields(parseExtraction(antwort)))).toBeLessThan(1000);
  }, 120_000);
});

describe("Angriff: verkleideter Steuersatz wird zu einem buchbaren Satz (#2805)", () => {
  it.each([
    "19,0000001",
    "19.000",
    "-19",
    "−19",
    "19e0",
    "1,9e1",
    "0x13",
    "+19",
    "１９",
    "١٩",
    "19\u200b",
    "\u202e91",
    "1.900",
    "1 9",
    "19 %%",
    "%19",
    "19/7",
    "19 und 7",
    "25,01",
    "100",
    "999999999999",
    "1".repeat(100_000),
    "Infinity",
    "NaN",
    "",
    "   ",
    "<img src=x onerror=alert(1)>",
    "7\u00007",
  ])("„%s“ ergibt keine Betragszeile und keine Belegzeile", (satz) => {
    const gelesen = felder({ betraege: [zeile(satz)], positionen: [position(satz)] });
    expect(gelesen.amounts).toEqual([]);
    expect(gelesen.positionen ?? null).toBeNull();
    // Kein Text aus dem Feld im Hinweis: nur feste Sätze und formatierte Zahlen
    for (const hinweis of gelesen.warnings) {
      expect(hinweis.length).toBeLessThan(300);
      for (const fremd of ["onerror", "\u202e", "\u0000"]) expect(hinweis).not.toContain(fremd);
    }
  });

  it.each([
    [-19, []],
    [19.0000001, []],
    [1e21, []],
    [2500.01, []],
    [25, [2500]],
  ])("JSON-Zahl %s ohne strukturierte Ausgabe", (satz, erwartet) => {
    const antwort = JSON.stringify({ ...basis, betraege: [{ ...zeile("19"), steuersatz: satz }] });
    expect(toFields(parseExtraction(antwort)).amounts.map((a) => a.taxRate)).toEqual(erwartet);
  });
});

describe.skipIf(!testDatabaseUrl)("Angriff: manipulierter Satz wird ohne Bestätigung gebucht oder weitergegeben (Postgres, #2805)", () => {
  let belege: typeof import("./index.ts");
  let extraction: typeof import("./extraction.ts");
  let grundlage: typeof import("./vorlagegrundlage.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    belege = await import("./index.ts");
    extraction = await import("./extraction.ts");
    grundlage = await import("./vorlagegrundlage.ts");
    await leeren(sql)`truncate document_cancellations, vat_returns, journal_lines, journal_entries, document_splits, document_amounts, documents,
      year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false)`;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const antwortet = (saetze: string[]) => {
    const ki: Extraction = { ...basis, betraege: saetze.map((satz) => zeile(satz, "100.00", "20.00")) };
    vi.mocked(extraction.extractDocument).mockResolvedValue({ extraction: ki, fields: extraction.toFields(ki) });
  };

  it.each([
    [["20"], /20\u00a0%: Bestätige den Durchschnittssatz/],
    [["7.8", "20"], /Höchstens ein eigener Satz je Beleg/],
    [["20", "7.8"], /Höchstens ein eigener Satz je Beleg/],
  ])(
    "der Haken für 7,8 %% gibt nach erneutem Auslesen %j nicht frei",
    async (neu, meldung) => {
      antwortet(["7.8"]);
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 28, 5, neu.length, neu[0]!.length]);
      const { id } = await belege.uploadDocument(actor, { bytes, filename: "beleg.jpg" });
      await sql`update documents set average_tax_rate_applies = true where id = ${id}`;
      antwortet(neu);
      await (await belege.reextractQueued(actor, id)).work;
      expect((await belege.getDocument(id))!.amounts.map((a) => a.taxRate).sort()).toEqual(neu.map((s) => Math.round(Number(s) * 100)).sort());
      await expect(belege.bookDocument(actor, id)).rejects.toThrow(meldung);
      expect((await sql`select count(*)::int as n from journal_entries`)[0]!.n).toBe(0);
    },
    60_000,
  );

  it("eine gespeicherte Auslesung mit sehr langem Satz bremst die Abschlagszeilen nicht", () => {
    const gespeichert = { positionen: [{ beschreibung: "Abschlag", steuersatz: LANG, netto: "10.00" }] };
    expect(dauer(() => grundlage.abschlagZeilenAus(gespeichert))).toBeLessThan(1000);
  }, 120_000);
});
