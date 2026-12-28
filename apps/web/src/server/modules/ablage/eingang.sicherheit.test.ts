import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/** Sicherheitsprüfung zu #1859: Was verlässt Haben, das der Inhaber nicht (mehr) will, und was bestimmt ein Fremder dabei? */
describe.skipIf(!testDatabaseUrl)("Ablage der Eingangsdokumente: Angriffe (Postgres)", () => {
  let ablage: typeof import("./index.ts");
  let anlegen: typeof import("../belege/beleg-anlegen.ts");
  let belege: typeof import("../belege/index.ts");
  let sql: postgres.Sql;
  let archiv: Empfaenger;
  const actor = "test-user";

  const ziel = (mehr: object = {}) => ({
    url: archiv.url,
    fileField: "datei",
    headerName: "",
    headerValue: "",
    fields: [{ name: "titel", value: "{art}|{nummer}|{kunde}|{dateiname}" }],
    file: "original" as const,
    linkTemplate: "",
    enabled: true,
    incoming: true,
    ...mehr,
  });
  const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7\n% ${text}\n%%EOF\n`);
  const beleg = (text: string) =>
    anlegen.insertDocument(actor, { bytes: pdf(text), filename: `${text}.pdf`, mimeType: "application/pdf", note: "", reference: null }, null);

  beforeAll(async () => {
    sql = await setupTestDb();
    ablage = await import("./index.ts");
    anlegen = await import("../belege/beleg-anlegen.ts");
    belege = await import("../belege/index.ts");
    archiv = await empfaengerStarten({ status: 201, body: { id: "4711" } });
  }, 30_000);

  afterAll(async () => {
    await archiv?.close();
    await sql?.end();
  });

  beforeEach(async () => {
    archiv.received.length = 0;
    archiv.queue.length = 0;
    await leeren(sql)`truncate archive_deliveries, archive_target, document_splits, document_amounts, documents, audit_log, company cascade`;
    await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', 'SKR03')`;
  });

  /** Führt `stopp` aus, während das Archiv die erste Datei annimmt, und gibt zurück, was danach noch ankam */
  async function nachStopp(stopp: () => Promise<void>) {
    await ablage.saveArchiveTarget(actor, ziel());
    for (const name of ["eins", "zwei", "drei"]) await beleg(name);
    let gestoppt = false;
    // Der Inhaber stoppt, bevor Haben die erste Antwort des Archivs verarbeitet
    const echtesFetch = globalThis.fetch;
    const spion = vi.spyOn(globalThis, "fetch").mockImplementation((async (...args: Parameters<typeof fetch>) => {
      const antwort = await echtesFetch(...args);
      if (!gestoppt) {
        gestoppt = true;
        await stopp();
      }
      return antwort;
    }) as typeof fetch);
    try {
      await ablage.deliverDocuments(actor, true);
    } finally {
      spion.mockRestore();
    }
    return archiv.received.slice(1).map((r) => r.files.datei!.name);
  }

  it("schickt nach dem Ausschalten der Eingangsdokumente im laufenden Lauf nichts mehr", async () => {
    expect(await nachStopp(() => ablage.saveArchiveTarget(actor, ziel({ incoming: false })))).toEqual([]);
  });

  it("schickt nach dem Entfernen des Ziels im laufenden Lauf nichts mehr", async () => {
    expect(await nachStopp(() => ablage.deleteArchiveTarget(actor))).toEqual([]);
  });

  it("schickt nach einem Wechsel der Adresse im laufenden Lauf nichts mehr an die alte", async () => {
    expect(await nachStopp(() => ablage.saveArchiveTarget(actor, ziel({ url: "http://127.0.0.1:9/neu" })))).toEqual([]);
  });

  it("lässt einen fremden Dateinamen (Mailanhang) weder Felder noch Kopfzeilen in die Anfrage schreiben", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const filename = `a.pdf"\r\nContent-Type: text/html\r\n\r\nx\r\n--grenze\r\nContent-Disposition: form-data; name="owner"\r\n\r\n1'); drop table documents;--`;
    const { id } = await belege.uploadDocument(actor, { bytes: pdf("boese"), filename });
    await vi.waitFor(async () => expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "uebertragen" }), { timeout: 10_000 });
    expect(archiv.received).toHaveLength(1);
    expect(Object.keys(archiv.received[0]!.fields)).toEqual(["titel"]);
    expect(Object.keys(archiv.received[0]!.files)).toEqual(["datei"]);
    expect(archiv.received[0]!.files.datei!.type).toBe("application/pdf");
    expect((await sql`select 1 from documents`).length).toBe(1);
  });

  it("setzt in fremden Lieferantennamen und Nummern keine weiteren Platzhalter ein", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id } = await beleg("platzhalter");
    await sql`update documents set supplier_name = '{dateiname}{constructor}', invoice_number = '{kunde}' where id = ${id}`;
    await ablage.deliverDocuments(actor, true);
    expect(archiv.received[0]!.fields.titel).toBe("Beleg|{kunde}|{dateiname}{constructor}|platzhalter.pdf");
  });
});
