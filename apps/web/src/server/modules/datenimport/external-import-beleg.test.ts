import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditNachtragen, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/**
 * Buchung mit Verweis auf ihren Beleg (#2651): Belegfeld 1 des DATEV-Stapels als `beleg` auf einen `invoice`-Eintrag
 * derselben Quelle. Journal und Kontenblatt führen zum Archivbeleg, die Archivseite zurück zu den Buchungen.
 */
describe.skipIf(!testDatabaseUrl)("Belegimport: Buchung verweist auf ihren Beleg (Postgres)", () => {
  let sql: postgres.Sql;
  let imports: typeof import("./external-import.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let database: typeof import("../../db/index.ts");
  const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj <</Type/Catalog>> endobj\n%%EOF");
  const beleg = (externalId = "r-1", number = "ER-17") => ({
    kind: "invoice" as const,
    type: "purchaseinvoice" as const,
    direction: "ausgabe" as const,
    externalId,
    number,
    date: "2026-02-03",
    dueDate: null,
    contactId: null,
    contactName: "Papierhandel Muster",
    currency: "EUR" as const,
    net: 11900,
    tax: 0,
    gross: 11900,
    taxes: [{ rate: 0, net: 11900, tax: 0 }],
    taxType: "vatfree",
    status: "paid" as const,
    payment: { openAmount: 0, paidDate: null, items: [] },
    pdfSha256: createHash("sha256").update(pdf).digest("hex"),
  });
  const buchung = (externalId: string, verweis: string | undefined, date: string, description: string, soll = "4930", haben = "1600") => ({
    kind: "journal" as const,
    externalId,
    ...(verweis === undefined ? {} : { beleg: verweis }),
    date,
    description,
    lines: [
      { account: soll, debit: 11900, credit: 0 },
      { account: haben, debit: 0, credit: 11900 },
    ],
  });
  const run = (entries: Parameters<typeof imports.runExternalImport>[1]["entries"], source = "Beispiel-Kanzlei") =>
    imports.runExternalImport("import-user", { version: 2, source, kontenrahmen: "SKR03", entries }, async () => pdf);
  const id = (result: Awaited<ReturnType<typeof run>>, externalId: string) => result.items.find((i) => i.externalId === externalId)!.id;

  beforeAll(async () => {
    sql = await setupTestDb();
    imports = await import("./external-import.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    database = await import("../../db/index.ts");
  }, 30_000);
  afterAll(async () => {
    await database?.closeDatabase();
    await sql?.end();
  });
  beforeEach(async () => {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`truncate seals, audit_log, audit_chain, company, contacts, cash_entries, journal_entries, external_imports, lexoffice_imports cascade`;
      await tx`insert into audit_chain (id, seq, hash) values (1, 0, haben_audit_genesis())`;
      await tx`set local session_replication_role = origin`;
      await auditNachtragen(tx);
    });
    await sql`insert into company (id,name,kleinunternehmer,rechtsform,kontenrahmen,bundesland) values (1,'Testbetrieb',true,'einzelunternehmen','SKR03','NI')`;
  });

  it("Journal und Kontenblatt führen zum Archivbeleg, der Archivbeleg zu allen Buchungen mit Datum, auch zur Stornobuchung", async () => {
    const result = await run([
      buchung("j-1", "r-1", "2026-02-03", "Bürobedarf ER-17"),
      buchung("j-2", "r-1", "2026-02-05", "Storno Bürobedarf ER-17", "1600", "4930"),
      buchung("j-3", undefined, "2026-02-06", "Ohne Belegfeld"),
      beleg(),
    ]);
    const archivbeleg = id(result, "r-1");

    const journal = await buchhaltung.loadJournal(2026, 2);
    expect(Object.fromEntries(journal.map((e) => [e.description, e.voucherId]))).toEqual({
      "Bürobedarf ER-17": archivbeleg,
      "Storno Bürobedarf ER-17": archivbeleg,
      "Ohne Belegfeld": null,
    });
    const blatt = await buchhaltung.kontenblatt("4930", buchhaltung.ledgerRange({ beginnMonat: 1 }, 2026, "m2"));
    expect(blatt.zeilen.map((z) => [z.description, z.voucherId])).toEqual([
      ["Bürobedarf ER-17", archivbeleg],
      ["Storno Bürobedarf ER-17", archivbeleg],
      ["Ohne Belegfeld", null],
    ]);

    expect(await buchhaltung.buchungenZumArchivbeleg(archivbeleg)).toEqual([
      { id: id(result, "j-1"), date: "2026-02-03", reversal: false },
      { id: id(result, "j-2"), date: "2026-02-05", reversal: false },
    ]);
  });

  it("ein späteres Paket verweist auf den Beleg eines früheren derselben Quelle; eine andere Quelle findet ihn nicht", async () => {
    const frueher = await run([beleg()]);
    const archivbeleg = id(frueher, "r-1");
    const spaeter = await run([buchung("j-1", "r-1", "2026-02-10", "Zahlung ER-17", "1600", "1200")]);
    expect((await buchhaltung.loadJournal(2026, 2)).map((e) => e.voucherId)).toEqual([archivbeleg]);

    await expect(run([buchung("j-9", "r-1", "2026-02-11", "Fremde Quelle")], "Andere-App")).rejects.toThrow("Buchung j-9: Beleg r-1 fehlt in dieser Quelle.");
    expect(await sql`select source from external_imports where source='Andere-App'`).toHaveLength(0);

    // Gleiche Quellidentität in einer anderen Quelle: jede Buchung führt zum Beleg ihrer eigenen Quelle
    const andere = await run([beleg("r-1", "ER-99"), buchung("j-9", "r-1", "2026-02-12", "Andere Quelle")], "Andere-App");
    const journal = await buchhaltung.loadJournal(2026, 2);
    expect(Object.fromEntries(journal.map((e) => [e.description, e.voucherId]))).toEqual({ "Zahlung ER-17": archivbeleg, "Andere Quelle": id(andere, "r-1") });
    expect((await buchhaltung.buchungenZumArchivbeleg(archivbeleg)).map((b) => b.id)).toEqual([id(spaeter, "j-1")]);
  });

  it("ein unbekannter Verweis bricht vor dem Schreiben ab und nennt den Eintrag", async () => {
    await expect(run([beleg(), buchung("j-1", "r-1", "2026-02-03", "Bürobedarf"), buchung("j-2", "r-9", "2026-02-04", "Tippfehler")])).rejects.toThrow(
      "Buchung j-2: Beleg r-9 fehlt in dieser Quelle.",
    );
    expect(await sql`select * from external_imports`).toHaveLength(0);
    expect(await sql`select * from journal_entries`).toHaveLength(0);
    expect(await sql`select * from lexoffice_vouchers`).toHaveLength(0);
  });

  it("ein Verweis auf eine frühere Buchung derselben Quelle ist kein Beleg", async () => {
    await run([buchung("j-1", undefined, "2026-02-03", "Frühere Buchung ohne Beleg")]);
    await expect(run([buchung("j-2", "j-1", "2026-02-04", "Verweis auf eine Buchung")])).rejects.toThrow("Buchung j-2: Beleg j-1 fehlt in dieser Quelle.");
    expect(await sql`select external_id from external_imports order by external_id`).toEqual([{ external_id: "j-1" }]);
  });

  it("Einträge ohne Verweis behalten den Payload-Hash früherer Versionen und kommen erneut als Dubletten", async () => {
    const ohne = {
      kind: "journal" as const,
      externalId: "j-1",
      date: "2026-01-05",
      description: "Übernommene ursprüngliche Buchung",
      lines: [
        { account: "1200", debit: 40000, credit: 0 },
        { account: "1400", debit: 0, credit: 40000 },
      ],
    };
    expect(await run([ohne], "test-app")).toMatchObject({ created: 1, duplicates: 0 });
    // Hash desselben Eintrags vor #2651, berechnet auf main f0a84712
    expect(await sql`select payload_hash from external_imports`).toEqual([
      { payload_hash: "eb15eec99edf540a399ca017056a321025b52d4c95e4894334d93ad99c8d865b" },
    ]);
    expect(await run([ohne], "test-app")).toMatchObject({ created: 0, duplicates: 1 });
    // Ein Verweis lässt sich an eine übernommene Buchung nicht nachträglich hängen
    await expect(run([beleg(), { ...ohne, beleg: "r-1" }], "test-app")).rejects.toThrow("Quellvorgang j-1 ist verändert");
  });
});
