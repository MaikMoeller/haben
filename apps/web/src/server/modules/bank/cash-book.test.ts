import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

// Die Tests zum Dateinamen rufen die Route als Inhaber auf
vi.mock("../../rollen.ts", async (original) => ({
  ...(await original<typeof import("../../rollen.ts")>()),
  requireUser: async () => ({ id: "test-user", name: "Inhaber", email: "inhaber@example.de", role: "inhaber" }),
}));

/** Kassenbuch je Monat, Quartal oder Jahr (#3363): Bestände, enthaltene Umsatzsteuer und Dateien */
describe.skipIf(!testDatabaseUrl)("Kassenbuch als Bericht (Postgres)", () => {
  let cash: typeof import("./index.ts");
  let documents: typeof import("../belege/documents.ts");
  let cancellation: typeof import("../belege/cancellation.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = "2026-11-15";
  const month = (m: string, last: number) => ({ von: `2026-${m}-01`, bis: `2026-${m}-${last}` });

  beforeAll(async () => {
    sql = await setupTestDb();
    cash = await import("./index.ts");
    documents = await import("../belege/documents.ts");
    cancellation = await import("../belege/cancellation.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate cash_entries, journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen)
      values (1, 'Testfirma GmbH & Co', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'SKR03')`;
  });

  async function cashDocument(date: string, amounts: { taxRate: number; net: number; tax: number }[], reverseCharge?: "eu") {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, amounts[0]!.net % 256, amounts.length, reverseCharge ? 1 : 0]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "kassenbon.jpg" });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Schreibwaren Huber",
        supplierUstId: reverseCharge ? "ATU12345675" : "",
        invoiceNumber: "B-17",
        documentDate: date,
        dueDate: null,
        category: "buero",
        payment: "kasse",
        note: "",
        ...(reverseCharge ? { reverseCharge } : {}),
        amounts,
      }),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  const csvRows = async (zeitraum: { von: string; bis: string }) =>
    (await cash.cashBookCsv(zeitraum))
      .trim()
      .split("\r\n")
      .slice(2)
      // Der Tag der Erfassung ist der Tag des Testlaufs; er und die Angabe zum Beleg dahinter haben eigene Tests
      .map((row) => row.replace(/;"\d{4}-\d{2}-\d{2}";"(ja|nein)?"$/, ""));

  it("der Endbestand eines Monats ist der Anfangsbestand des nächsten, auch über einen Monat ohne Bewegung", async () => {
    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-08-31", amount: 10_000 }, today);
    await cash.createCashEntry(actor, { kind: "entnahme", date: "2026-10-01", amount: 2_500 }, today);
    const books = [];
    for (const z of [month("08", 31), month("09", 30), month("10", 31)]) books.push(await cash.cashBook(z));
    expect(books.map((b) => [b.opening, b.entries.length, b.closing])).toEqual([
      [0, 1, 10_000],
      [10_000, 0, 10_000],
      [10_000, 1, 7_500],
    ]);
    // Bestand heute gilt unabhängig vom gezeigten Zeitraum
    expect(books.map((b) => b.current)).toEqual([7_500, 7_500, 7_500]);
    expect(await cash.cashBook({ von: "2026-07-01", bis: "2026-09-30" })).toMatchObject({ opening: 0, closing: 10_000 });
    expect((await cash.cashBookCsv(month("10", 31))).split("\r\n")[1]).toBe('"";"2026-10-01";"Anfangsbestand";"";;;100,00;"";"";"";"";"";;"";"";""');
  });

  it("Beleg mit zwei Steuersätzen: Nummer, Sätze und Steuer an der Zeile und mit umgekehrtem Vorzeichen an der Gegenzeile", async () => {
    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-09-01", amount: 50_000, text: "Wechselgeld" }, today);
    const id = await cashDocument("2026-09-10", [
      { taxRate: 1900, net: 2_000, tax: 380 },
      { taxRate: 700, net: 1_000, tax: 70 },
    ]);
    await cancellation.cancelDocument(actor, id, {}, "2026-10-05");
    const [einlage, beleg] = await csvRows(month("09", 30));
    expect(einlage).toContain('"Wechselgeld";500,00;;500,00;"";"";"";"";"";;"1890"');
    expect(beleg).toMatch(/;;34,50;465,50;"[0-9a-f-]{36}";"";"";"19 % und 7 %";"B-17";-4,50;"4930"$/);
    const [gegenzeile] = await csvRows(month("10", 31));
    expect(gegenzeile).toMatch(/;34,50;;500,00;"";"[0-9a-f-]{36}";"";"19 % und 7 %";"B-17";4,50;"4930"$/);
  });

  it("§ 13b: Die selbst geschuldete Steuer ist nicht im bezahlten Betrag enthalten", async () => {
    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-09-01", amount: 50_000 }, today);
    await cashDocument("2026-09-10", [{ taxRate: 1900, net: 10_000, tax: 1_900 }], "eu");
    expect((await csvRows(month("09", 30)))[1]).toMatch(/;;100,00;400,00;"[0-9a-f-]{36}";"";"";"";"B-17";;"4930"$/);
  });

  it("Bareinnahme ohne Rechnung: Steuer aus dem Satz, steuerfrei mit Grund statt Betrag", async () => {
    await cash.createCashIncome(actor, { date: "2026-09-05", amount: 10_700, text: "Buchstand", steuer: { behandlung: "regulaer", steuersatz: 700 } }, today);
    await cash.createCashIncome(actor, { date: "2026-09-06", amount: 5_000, text: "Unterricht", steuer: { behandlung: "steuerfrei", steuersatz: 0 } }, today);
    const [buch, unterricht] = await csvRows(month("09", 30));
    expect(buch).toMatch(/"7 %";"";7,00;"8300"$/);
    expect(unterricht).toMatch(/"steuerfrei \(§ 4 Nr\. 8 bis 29 UStG\)";"";;"8100"$/);
  });

  it.each([
    ["SKR03", "SKR04", "1890", "8400"],
    ["SKR04", "SKR03", "2180", "4400"],
  ])("Wechsel von %s zu %s: das alte Jahr behält Kassenkonto und Gegenkonten", async (before, after, privat, erloese) => {
    await sql`update company set kontenrahmen = ${before}`;
    await cash.createCashEntry(actor, { kind: "einlage", date: "2025-03-01", amount: 10_000 }, today);
    await cash.createCashIncome(actor, { date: "2025-03-02", amount: 11_900, text: "Markt", steuer: { behandlung: "regulaer", steuersatz: 1900 } }, today);
    await sql`update company set kontenrahmen = ${after}`;
    const rows = (await cash.cashBookCsv(2025)).trim().split("\r\n").slice(2);
    expect(rows.map((r) => r.split(";").at(-3))).toEqual([`"${privat}"`, `"${erloese}"`]);
    // Auch ein Monat ohne Bewegung gehört zum Kontenrahmen seines Jahres, ein neues Jahr zum heutigen
    expect((await cash.cashBook({ von: "2025-05-01", bis: "2025-05-31" })).kontenrahmen).toBe(before);
    expect((await cash.cashBook(2026)).kontenrahmen).toBe(after);
  });

  it("nennt den Tag der Erfassung nach deutscher Zeit, auch bei einem nachgetragenen Eintrag", async () => {
    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-03-02", amount: 10_000 }, today);
    // 23:30 Uhr UTC am 31. März ist in Deutschland schon der 1. April
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update cash_entries set created_at = '2026-03-31T23:30:00Z'`;
    });
    expect((await cash.cashBook(month("03", 31))).entries).toMatchObject([{ date: "2026-03-02", recordedOn: "2026-04-01" }]);
    expect((await cash.cashBookCsv(month("03", 31))).trim()).toMatch(/;"1890";"2026-04-01";"nein"$/);
  });

  it("CSV: Formelschutz setzt das Hochkomma auch vor einem führenden Zeilenumbruch", async () => {
    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-09-01", amount: 10_000, text: "Wechselgeld" }, today);
    // Der normale Eingang trimmt führende Leerzeichen; ein Bestandstext mit führendem LF kommt deshalb per gezieltem
    // Update unverändert an den Berichtsweg. Das testet die Exportgrenze, kein belegter normaler Angriffspfad.
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update cash_entries set text = ${"\n=2+3"}`;
    });
    // Hochkomma VOR dem führenden LF, das immer vorhandene Quoting des Textfelds bleibt
    expect(await cash.cashBookCsv(month("09", 30))).toContain(`"'\n=2+3"`);
  });

  it("Dateien für den gewählten Zeitraum: CSV und PDF mit dem Betrieb im Namen, auch ohne Bewegung", async () => {
    const csv = await cash.cashBookFile(month("09", 30), "csv", today);
    expect(csv.filename).toBe("Kassenbuch-2026-09-Testfirma-GmbH-&-Co.csv");
    const pdf = await cash.cashBookFile({ von: "2026-07-01", bis: "2026-09-30" }, "pdf", today);
    expect(pdf.filename).toBe("Kassenbuch-2026-Q3-Testfirma-GmbH-&-Co.pdf");
    expect(pdf.format === "pdf" && Buffer.from(pdf.pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });

  it.each([
    ["Trenner und Punkt am Ende", "Mustermann IT · Max Mustermann e.K.", "-Mustermann-IT-Max-Mustermann-e.K"],
    ["Sonderzeichen am Rand", '"Bau" – Nord?', "-Bau-Nord"],
    ["Header und Pfad", 'Evil"\r\nBcc: x@example.com; filename="../x.exe', "-Evil-Bcc-x@example.com;-filename=-..-x.exe"],
    ["sehr langer Name", "ü".repeat(200), `-${"ü".repeat(88)}`],
    ["nur Sonderzeichen", "///", ""],
    ["ohne Namen", "", ""],
  ])("Dateiname wie bei allen anderen Dateien (#2535): %s", async (_, name, ende) => {
    await sql`update company set name = ${name} where id = 1`;
    const { Route } = await import("../../../routes/api/kasse/$format.ts");
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"format">) => Promise<Response> } };
    for (const format of ["csv", "pdf"]) {
      const antwort = await handlers.GET({ request: new Request(`http://localhost/api/kasse/${format}?jahr=2026&zeitraum=m9`), params: { format } });
      expect(antwort.status).toBe(200);
      const header = antwort.headers.get("Content-Disposition")!;
      expect(header).toMatch(/^attachment; filename\*=UTF-8''[A-Za-z0-9\-._~!%]+$/);
      expect(decodeURIComponent(header.split("''")[1]!)).toBe(`Kassenbuch-2026-09${ende}.${format}`);
    }
  });
});
