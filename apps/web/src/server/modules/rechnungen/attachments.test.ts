import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

type Sent = { attachments?: { filename: string; contentType: string; content: Buffer | string }[] };

/** Kleinste Datei, die Haben am Inhalt als PDF erkennt; der Text macht jede Datei eindeutig */
const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe.skipIf(!testDatabaseUrl)("Zusätzliche Anhänge an Rechnungen (Postgres)", () => {
  let attachments: typeof import("./attachments.ts");
  let invoices: typeof import("./index.ts");
  let invoiceMail: typeof import("./invoice-mail.ts");
  let mail: typeof import("../mail/mail.ts");
  let storage: typeof import("../../storage.ts");
  let exporter: typeof import("../archiv/export.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const sent: Sent[] = [];
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    attachments = await import("./attachments.ts");
    invoices = await import("./index.ts");
    invoiceMail = await import("./invoice-mail.ts");
    mail = await import("../mail/mail.ts");
    storage = await import("../../storage.ts");
    exporter = await import("../archiv/export.ts");
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: Sent) => {
          sent.push(message);
          return transport.sendMail(message);
        },
      } as unknown as ReturnType<typeof nodemailer.createTransport>;
    });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    sent.length = 0;
    await leeren(sql)`truncate mail_log, mail_settings, journal_lines, journal_entries, invoice_attachments, invoice_lines, invoices,
      invoice_number_counters, documents, contact_versions, contacts, company, seals, audit_log cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const stammdaten = await import("../stammdaten/index.ts");
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "10001",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    contactId = contact.id;
  });

  async function draft(format: "zugferd" | "xrechnung-cii" = "zugferd") {
    return invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format,
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
  }

  it("hängt PDF-Dateien an den Entwurf, dieselbe Datei nur einmal, und entfernt sie wieder samt Datei", async () => {
    const { id } = await draft();
    const first = await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "C:\\Projekte\\Stundenzettel September" });
    const second = await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Abnahme"), filename: "abnahme.pdf" });
    expect(first.duplicate).toBe(false);
    expect(await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "nochmal.pdf" })).toEqual({
      id: first.id,
      duplicate: true,
    });

    const list = await attachments.listInvoiceAttachments(id);
    expect(list.map((a) => a.filename)).toEqual(["Stundenzettel September.pdf", "abnahme.pdf"]);
    expect(list[0]!.size).toBe(pdf("Stundenzettel").byteLength);
    const loaded = await attachments.loadInvoiceAttachment(second.id);
    expect(loaded).toMatchObject({ filename: "abnahme.pdf", mimeType: "application/pdf" });
    expect(new TextDecoder().decode(loaded!.bytes)).toContain("Abnahme");

    const [audit] = await sql`select count(*)::int as n from audit_log where table_name = 'invoice_attachments' and action = 'INSERT'`;
    expect(audit!.n).toBe(2);

    await attachments.removeInvoiceAttachment(actor, id, second.id);
    expect((await attachments.listInvoiceAttachments(id)).map((a) => a.id)).toEqual([first.id]);
    await expect(storage.loadFile(storage.sha256Of(pdf("Abnahme")))).rejects.toThrow();
    await expect(attachments.removeInvoiceAttachment(actor, id, second.id)).rejects.toThrow("Anhang nicht gefunden.");
  });

  it("prüft Typ am Inhalt und Größe: nur PDF, nicht leer, höchstens 20 MB", async () => {
    const { id } = await draft();
    await expect(attachments.addInvoiceAttachment(actor, id, { bytes: PNG, filename: "foto.pdf" })).rejects.toThrow(
      "foto.pdf: Als Anhang sind nur PDF-Dateien erlaubt.",
    );
    await expect(attachments.addInvoiceAttachment(actor, id, { bytes: new Uint8Array(0), filename: "leer.pdf" })).rejects.toThrow(
      "leer.pdf: Die Datei ist leer.",
    );
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    big.set(pdf("groß"));
    await expect(attachments.addInvoiceAttachment(actor, id, { bytes: big, filename: "gross.pdf" })).rejects.toThrow("gross.pdf: größer als 20 MB.");
    expect(attachments.attachmentFileProblem({ bytes: pdf("ok"), filename: "ok.pdf" })).toBeNull();
    expect(await attachments.listInvoiceAttachments(id)).toEqual([]);
  });

  it("höchstens zehn Anhänge je Rechnung", async () => {
    const { id } = await draft();
    for (let i = 0; i < MAX_INVOICE_ATTACHMENTS; i++) {
      await attachments.addInvoiceAttachment(actor, id, { bytes: pdf(`Nachweis ${i}`), filename: `nachweis-${i}.pdf` });
    }
    await expect(attachments.addInvoiceAttachment(actor, id, { bytes: pdf("elf"), filename: "elf.pdf" })).rejects.toThrow("Höchstens 10 Anhänge je Rechnung.");
  });

  it("sperrt die Anhänge mit dem Festschreiben, in der App und in der Datenbank, und versiegelt sie mit der Rechnung", async () => {
    const { id } = await draft();
    const { id: attachmentId } = await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "stundenzettel.pdf" });
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);

    await expect(attachments.addInvoiceAttachment(actor, id, { bytes: pdf("später"), filename: "spaeter.pdf" })).rejects.toThrow(/festgeschrieben/);
    await expect(attachments.removeInvoiceAttachment(actor, id, attachmentId)).rejects.toThrow(/festgeschrieben/);
    await expect(sql`delete from invoice_attachments where id = ${attachmentId}`).rejects.toThrow(/Anhänge sind unveränderlich/);
    await expect(sql`update invoice_attachments set filename = 'anders.pdf' where id = ${attachmentId}`).rejects.toThrow(/Anhänge sind unveränderlich/);
    await expect(
      sql`insert into invoice_attachments (invoice_id, filename, mime_type, sha256, size) values (${id}, 'x.pdf', 'application/pdf', ${"a".repeat(64)}, 1)`,
    ).rejects.toThrow(/Anhänge sind unveränderlich/);

    // Weiterhin abrufbar
    expect((await attachments.loadInvoiceAttachment(attachmentId))?.filename).toBe("stundenzettel.pdf");

    // Das Siegel der Rechnung schließt die Anhänge ein; die Integritätsprüfung findet nichts
    const [seal] = await sql`select d.body::jsonb as dokument from seals s join seal_documents d on d.seal_id = s.id
      where s.table_name = 'invoices' and s.row_id = ${id}`;
    expect(seal!.dokument.invoice_attachments).toHaveLength(1);
    const problems = await sql`select * from haben_integrity_problems()`;
    expect(problems).toEqual([]);
  });

  it("ein Siegel ohne Anhänge in seinen Spalten (vor 0125) ergibt denselben Inhalt wie bisher", async () => {
    const { id } = await draft();
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    // Format 0 legt im Dokument nur den Verweis auf das PDF ab. Im ursprünglichen Text steht das PDF selbst.
    const [row] = await sql`
      select haben_seal_hashed(haben_seal_legacy(haben_seal_build(f.builder, ${id}), s.cols)::text, f.content_paths) as ohne,
             jsonb_build_object(
               'invoices', (select haben_pick(to_jsonb(i), s.cols -> 'invoices') from invoices i where i.id = ${id}),
               'invoice_lines', (select jsonb_agg(haben_pick(to_jsonb(l), s.cols -> 'invoice_lines') order by l.id)
                                   from invoice_lines l where l.invoice_id = ${id}),
               'invoice_taxes', (select jsonb_agg(haben_pick(to_jsonb(t), s.cols -> 'invoice_taxes') order by t.rate)
                                   from invoice_taxes t where t.invoice_id = ${id}))::text as bisher
        from seal_formats f
       cross join (select (haben_seal_legacy_defaults() -> 'invoices') - 'invoice_attachments' as cols) s
       where f.table_name = 'invoices' and f.format = 0`;
    expect(row!.ohne).toBe(row!.bisher);
  });

  it("ein gelöschter Entwurf nimmt seine Anhänge und deren Dateien mit", async () => {
    const { id } = await draft();
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Entwurf"), filename: "entwurf.pdf" });
    await invoices.deleteDraft(actor, id);
    expect(await sql`select id from invoice_attachments`).toEqual([]);
    await expect(storage.loadFile(storage.sha256Of(pdf("Entwurf")))).rejects.toThrow();
  });

  it("die Datei bleibt liegen, solange ein Beleg sie nutzt", async () => {
    const belege = await import("../belege/index.ts");
    const bytes = pdf("geteilt");
    await belege.uploadDocument(actor, { bytes, filename: "beleg.pdf" });
    const { id } = await draft();
    const attachment = await attachments.addInvoiceAttachment(actor, id, { bytes, filename: "anhang.pdf" });
    await attachments.removeInvoiceAttachment(actor, id, attachment.id);
    expect(new TextDecoder().decode(await storage.loadFile(storage.sha256Of(bytes)))).toContain("geteilt");
  });

  it("versendet nur die ausgewählten Anhänge; das Protokoll nennt die tatsächlich versandten Dateien", async () => {
    const { id } = await draft("xrechnung-cii");
    const zettel = await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "stundenzettel.pdf" });
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Intern"), filename: "intern.pdf" });
    const final = await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    await mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "rechnung@testfirma.example",
      reminderTo: "max@testfirma.example",
      remindersEnabled: false,
      reminderDays: [],
    });

    const mailDraft = await invoiceMail.invoiceMailDraft(id);
    expect(mailDraft.attachments).toEqual([`Rechnung-${final.number}-Testfirma.pdf`, `Rechnung-${final.number}-cii-Testfirma.xml`]);
    expect(mailDraft.extraAttachments.map((a) => a.filename)).toEqual(["stundenzettel.pdf", "intern.pdf"]);

    const result = await invoiceMail.sendInvoiceMail(actor, id, {
      to: "buchhaltung@nordwerk.example",
      subject: "Rechnung",
      body: "Anbei.",
      attachmentIds: [zettel.id],
    });
    expect(result.ok).toBe(true);
    const files = [`Rechnung-${final.number}-Testfirma.pdf`, `Rechnung-${final.number}-cii-Testfirma.xml`, "stundenzettel.pdf"];
    expect(sent[0]!.attachments!.map((a) => a.filename)).toEqual(files);
    // Der JSON-Transport von nodemailer legt den Inhalt als Base64 ab
    expect(Buffer.from(String(sent[0]!.attachments![2]!.content), "base64").toString()).toContain("Stundenzettel");
    const [log] = await invoiceMail.mailsForInvoice(id);
    expect(log!.attachments).toEqual(files);

    // Ohne Auswahl gehen nur PDF und XML
    await invoiceMail.sendInvoiceMail(actor, id, { to: "buchhaltung@nordwerk.example", subject: "Rechnung", body: "Anbei." });
    expect(sent[1]!.attachments!.map((a) => a.filename)).toEqual(files.slice(0, 2));

    // Ein Anhang einer anderen Rechnung lässt sich nicht unterschieben
    const other = await draft();
    const foreign = await attachments.addInvoiceAttachment(actor, other.id, { bytes: pdf("fremd"), filename: "fremd.pdf" });
    await expect(
      invoiceMail.sendInvoiceMail(actor, id, { to: "buchhaltung@nordwerk.example", subject: "Rechnung", body: "Anbei.", attachmentIds: [foreign.id] }),
    ).rejects.toThrow("Ein gewählter Anhang gehört nicht zu dieser Rechnung.");
    expect(sent).toHaveLength(2);
  });

  it("das Jahresarchiv enthält die Anhänge festgeschriebener Rechnungen mit anhaenge.csv, Entwürfe nicht", async () => {
    const { id } = await draft();
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "Stundenzettel September.pdf" });
    const final = await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    const open = await draft();
    await attachments.addInvoiceAttachment(actor, open.id, { bytes: pdf("Entwurf"), filename: "entwurf.pdf" });

    const { unzipSync } = await import("fflate");
    const chunks: Uint8Array[] = [];
    for await (const chunk of exporter.exportYear(2026)) chunks.push(chunk);
    const zip = unzipSync(Buffer.concat(chunks));
    const path = `rechnungen/anhaenge/${final.number}_Stundenzettel-September.pdf`;
    expect(new TextDecoder().decode(zip[path]!)).toContain("Stundenzettel");
    expect(Object.keys(zip).filter((p) => p.startsWith("rechnungen/anhaenge/"))).toEqual([path, "rechnungen/anhaenge/anhaenge.csv"]);
    const csv = new TextDecoder().decode(zip["rechnungen/anhaenge/anhaenge.csv"]!);
    expect(csv).toContain(`${final.number};Stundenzettel September.pdf;${final.number}_Stundenzettel-September.pdf;`);
    expect(csv).toContain(storage.sha256Of(pdf("Stundenzettel")));
    expect(new TextDecoder().decode(zip["pruefsummen.sha256"]!)).toContain(path);
  });

  it("eine Rechnungskorrektur übernimmt die Anhänge der Rechnung in ihren Entwurf, Storno nicht (#2166)", async () => {
    const { id } = await draft();
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Stundenzettel"), filename: "stundenzettel.pdf" });
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Leistungsnachweis"), filename: "nachweis.pdf" });
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    const original = await attachments.listInvoiceAttachments(id);

    const correction = await invoices.createCorrection(actor, id, "2026-09-15");
    const copied = await attachments.listInvoiceAttachments(correction.id);
    const key = (rows: typeof original) => rows.map((a) => [a.filename, a.sha256, a.size]);
    expect(copied).toHaveLength(2);
    expect(key(copied)).toEqual(key(original));
    expect(copied.map((a) => a.id)).not.toEqual(original.map((a) => a.id));

    // Im Entwurf entfernen und ergänzen; die Rechnung behält ihre Anhänge und die Datei bleibt ladbar
    await attachments.removeInvoiceAttachment(actor, correction.id, copied[0]!.id);
    await attachments.addInvoiceAttachment(actor, correction.id, { bytes: pdf("neu"), filename: "neu.pdf" });
    expect(key(await attachments.listInvoiceAttachments(id))).toEqual(key(original));
    expect(await attachments.loadInvoiceAttachment(original[0]!.id)).not.toBeNull();
    expect((await attachments.listInvoiceAttachments(correction.id)).map((a) => a.filename).sort()).toEqual(["neu.pdf", copied[1]!.filename].sort());
    expect(await sql`select * from haben_integrity_problems()`).toEqual([]);

    // Storno wird sofort festgeschrieben und nimmt keine Anhänge mit
    const other = await draft();
    await attachments.addInvoiceAttachment(actor, other.id, { bytes: pdf("Stundenzettel"), filename: "stundenzettel.pdf" });
    await invoices.finalizeInvoice(actor, other.id, kleinunternehmerStand);
    const storno = await invoices.cancelInvoice(actor, other.id, "2026-09-16");
    expect(await attachments.listInvoiceAttachments(storno.id)).toEqual([]);
    expect(await attachments.listInvoiceAttachments(other.id)).toHaveLength(1);
    expect(await sql`select * from haben_integrity_problems()`).toEqual([]);
  });

  it("eine Rechnungskorrektur ohne Anhänge an der Rechnung hat keine (#2166)", async () => {
    const { id } = await draft();
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    const correction = await invoices.createCorrection(actor, id, "2026-09-15");
    expect(await attachments.listInvoiceAttachments(correction.id)).toEqual([]);
  });

  it("nachgereichte Anhänge an festgeschriebener Rechnung: speichert append-only, lässt Siegel unverändert, protokolliert und exportiert mit Datum", async () => {
    const { id } = await draft();
    await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Entwurf-Anhang"), filename: "entwurf-anhang.pdf" });
    const final = await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);

    const [sealBefore] = await sql`select s.digest, d.body::text as body from seals s join seal_documents d on d.seal_id = s.id
      where s.table_name = 'invoices' and s.row_id = ${id}`;

    // Nachreichen an Entwurf wird abgelehnt (App und DB-Trigger)
    const open = await draft();
    await expect(attachments.addPostInvoiceAttachment(actor, open.id, { bytes: pdf("zu-frueh"), filename: "zu-frueh.pdf" })).rejects.toThrow(
      /festgeschrieben/i,
    );
    await expect(
      sql`insert into invoice_post_attachments (invoice_id, filename, mime_type, sha256, size) values (${open.id}, 'x.pdf', 'application/pdf', ${"b".repeat(64)}, 1)`,
    ).rejects.toThrow(/Entwurf/);

    // Nachreichen an festgeschriebener Rechnung klappt
    const added = await attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("Nachgereicht"), filename: "abnahme-nachgereicht.pdf" });
    expect(added.duplicate).toBe(false);

    // Duplikat aus Entwurf oder erneut nachgereicht wird erkannt
    const dupDraft = await attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("Entwurf-Anhang"), filename: "entwurf-anhang.pdf" });
    expect(dupDraft.duplicate).toBe(true);
    const dupPost = await attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("Nachgereicht"), filename: "anders.pdf" });
    expect(dupPost.duplicate).toBe(true);
    expect(dupPost.id).toBe(added.id);

    // Liste, Laden und Mail-Auswahl enthalten beide
    const list = await attachments.listInvoiceAttachments(id);
    expect(list.map((a) => a.filename)).toEqual(["entwurf-anhang.pdf", "abnahme-nachgereicht.pdf"]);
    expect((await attachments.loadInvoiceAttachment(added.id))?.filename).toBe("abnahme-nachgereicht.pdf");
    const mailAttachments = await attachments.attachmentsForMail(id, [added.id]);
    expect(mailAttachments.map((a) => a.filename)).toEqual(["abnahme-nachgereicht.pdf"]);

    // Append-only in der Datenbank und über removeInvoiceAttachment
    await expect(attachments.removeInvoiceAttachment(actor, id, added.id)).rejects.toThrow(/festgeschrieben/);
    await expect(sql`delete from invoice_post_attachments where id = ${added.id}`).rejects.toThrow();
    await expect(sql`update invoice_post_attachments set filename = 'anders.pdf' where id = ${added.id}`).rejects.toThrow();

    // Siegel der Rechnung bleibt identisch, Integritätsprüfung sauber
    const [sealAfter] = await sql`select s.digest, d.body::text as body from seals s join seal_documents d on d.seal_id = s.id
      where s.table_name = 'invoices' and s.row_id = ${id}`;
    expect(sealAfter).toEqual(sealBefore);
    expect(await sql`select * from haben_integrity_problems()`).toEqual([]);

    // Eintrag im Änderungsprotokoll (audit_log) mit Datum und Akteur
    const [audit] = await sql`select actor, at, action, new_value->>'filename' as filename from audit_log
      where table_name = 'invoice_post_attachments' and row_id = ${added.id}`;
    expect(audit).toMatchObject({ actor, action: "INSERT", filename: "abnahme-nachgereicht.pdf" });
    expect(String(audit!.at)).toMatch(/^\d{4}-\d{2}-\d{2}/);

    // Jahresarchiv enthält den nachgereichten Anhang mit Datum in anhaenge.csv
    const { unzipSync } = await import("fflate");
    const chunks: Uint8Array[] = [];
    for await (const chunk of exporter.exportYear(2026)) chunks.push(chunk);
    const zip = unzipSync(Buffer.concat(chunks));
    const path = `rechnungen/anhaenge/${final.number}_abnahme-nachgereicht.pdf`;
    expect(new TextDecoder().decode(zip[path]!)).toContain("Nachgereicht");
    const csv = new TextDecoder().decode(zip["rechnungen/anhaenge/anhaenge.csv"]!);
    expect(csv).toContain("Angehängt am");
    expect(csv).toContain(`${final.number};abnahme-nachgereicht.pdf;${final.number}_abnahme-nachgereicht.pdf;`);
    expect(csv).toContain(added.id);

    // Rechnungskorrektur übernimmt auch nachgereichte Anhänge
    const correction = await invoices.createCorrection(actor, id, "2026-09-15");
    expect((await attachments.listInvoiceAttachments(correction.id)).map((a) => a.filename)).toEqual(["entwurf-anhang.pdf", "abnahme-nachgereicht.pdf"]);
  });

  it("uploadInvoiceAttachment lehnt veralteten Entwurfsstand (basis) ab, wenn die Rechnung inzwischen festgeschrieben wurde", async () => {
    const { id } = await draft();
    const first = await attachments.addInvoiceAttachment(actor, id, { bytes: pdf("Vorher"), filename: "vorher.pdf" }, "0:0");
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    await expect(
      attachments.uploadInvoiceAttachment(actor, id, { bytes: pdf("Verspätet"), filename: "verspaetet.pdf" }, first.version ?? "1:1"),
    ).rejects.toThrow(/festgeschrieben/);
  });

  it("zählt Entwurfs- und nachgereichte Anhänge gemeinsam gegen das Limit von 10", async () => {
    const { id } = await draft();
    for (let i = 0; i < 8; i++) {
      await attachments.addInvoiceAttachment(actor, id, { bytes: pdf(`D-${i}`), filename: `d-${i}.pdf` });
    }
    await invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
    await attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("P-8"), filename: "p-8.pdf" });
    await attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("P-9"), filename: "p-9.pdf" });
    await expect(attachments.addPostInvoiceAttachment(actor, id, { bytes: pdf("P-10"), filename: "p-10.pdf" })).rejects.toThrow(
      "Höchstens 10 Anhänge je Rechnung.",
    );
  });
});
