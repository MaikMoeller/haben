import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { removeFile, storeFile } from "../../storage.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/**
 * Ablage der Eingangsdokumente (#1859): Belege, Bescheide, Verträge der Dauerbelege und Anhänge gehen auf Wunsch beim
 * Eingang an dasselbe Ziel wie die Rechnungen, jede Datei je Adresse einmal.
 */
describe.skipIf(!testDatabaseUrl)("Ablage der Eingangsdokumente (Postgres)", () => {
  let ablage: typeof import("./index.ts");
  let lauf: typeof import("./lauf.ts");
  let anlegen: typeof import("../belege/beleg-anlegen.ts");
  let belege: typeof import("../belege/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let archiv: Empfaenger;
  const actor = "test-user";
  let contactId: string;

  const ziel = (mehr: object = {}) => ({
    url: archiv.url,
    fileField: "datei",
    headerName: "",
    headerValue: "",
    fields: [{ name: "titel", value: "{art}|{nummer}|{kunde}|{dateiname}" }],
    file: "original" as const,
    linkTemplate: "https://archiv.example/dokumente/{id}",
    enabled: true,
    incoming: true,
    ...mehr,
  });

  const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7\n% ${text}\n%%EOF\n`);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  /** Ohne den Anstoß nach dem Hochladen, damit die Zählung der Versuche feststeht */
  const beleg = async (text: string, reference: { externalSource: string; externalId: string } | null = null) => {
    const bytes = pdf(text);
    const { id } = await anlegen.insertDocument(actor, { bytes, filename: `${text}.pdf`, mimeType: "application/pdf", note: "", reference }, null);
    return { id, bytes };
  };
  const gesendet = () => archiv.received.map((r) => r.files.datei!.name).sort();
  const zeilen = () => sql`select sha256, status, attempts, invoice_id from archive_deliveries order by created_at`;

  beforeAll(async () => {
    sql = await setupTestDb();
    ablage = await import("./index.ts");
    lauf = await import("./lauf.ts");
    anlegen = await import("../belege/beleg-anlegen.ts");
    belege = await import("../belege/index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    archiv = await empfaengerStarten({ status: 201, body: { id: "4711" } });
  }, 30_000);

  afterAll(async () => {
    await archiv?.close();
    await sql?.end();
  });

  beforeEach(async () => {
    archiv.received.length = 0;
    archiv.queue.length = 0;
    await leeren(sql)`truncate archive_deliveries, archive_target, postfach_documents, postfach_requests, recurring_documents, document_splits,
      document_amounts, documents, seals, audit_log, journal_lines, journal_entries, invoice_attachments, invoice_post_attachments, invoice_lines,
      invoices, invoice_number_counters, quote_attachments, quote_lines, quotes, quote_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    const contact = await contacts.createContact(actor, {
      kundennummer: "10001",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "einkauf@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    contactId = contact.id;
  });

  it("bleibt ohne den Schalter aus: kein Beleg geht ins Archiv und am Beleg steht kein Stand", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const { id } = await beleg("ohne-schalter");
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(archiv.received).toHaveLength(0);
    expect(await ablage.deliveryForDocument(id)).toBeNull();
  });

  it("schickt den hochgeladenen Beleg gleich beim Eingang, einmal und unter seinem Namen", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const bytes = pdf("eingang");
    const { id } = await belege.uploadDocument(actor, { bytes, filename: "eingang.pdf" });
    await vi.waitFor(async () => expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "uebertragen" }), { timeout: 10_000 });
    expect(gesendet()).toEqual(["eingang.pdf"]);
    expect(sha(archiv.received[0]!.files.datei!.bytes)).toBe(sha(bytes));
    expect(archiv.received[0]!.fields.titel).toBe("Beleg|||eingang.pdf");
    expect(await ablage.deliveryForDocument(id)).toMatchObject({ link: "https://archiv.example/dokumente/4711" });

    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(await zeilen()).toMatchObject([{ sha256: sha(bytes), status: "uebertragen", attempts: 1, invoice_id: null }]);
    const audit = await sql`select action from audit_log where table_name = 'archive_deliveries'`;
    expect(audit.map((a) => a.action)).toEqual(["INSERT"]);
  });

  it("schickt keine Belege mit externer Referenz zurück an das Archiv (#1685), auch nicht in einer Neuerfassung", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id, bytes } = await beleg("aus-dem-archiv", { externalSource: "archiv", externalId: "17" });
    // Die Neuerfassung nach einem Storno teilt sich die Datei und trägt keine Referenz
    await sql`insert into documents (sha256, filename, mime_type, size, replaces_document_id)
      values (${sha(bytes)}, 'aus-dem-archiv.pdf', 'application/pdf', ${bytes.byteLength}, ${id})`;
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(archiv.received).toHaveLength(0);
    expect(await ablage.deliveryForDocument(id)).toBeNull();
  });

  it("schickt nichts von vor dem Einschalten, aber was in einer Pause ankam", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    await beleg("davor");
    await ablage.saveArchiveTarget(actor, ziel());
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    await beleg("in-der-pause");
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 0 });
    await ablage.saveArchiveTarget(actor, ziel());
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 1, fehler: 0 });
    expect(gesendet()).toEqual(["in-der-pause.pdf"]);
  });

  it("wiederholt nach einem Fehler, nennt ihn in den Einstellungen und überträgt dann einmal", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id } = await beleg("wartung");
    expect(await ablage.deliveryForDocument(id)).toEqual({ status: "wartet" });
    archiv.queue.push({ status: 503 });
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 1 });
    expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "fehler", httpStatus: 503, attempts: 1 });
    expect((await ablage.archiveTargetOverview()).failed).toMatchObject([{ invoiceId: null, documentId: id, label: "wartung.pdf" }]);

    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 1, fehler: 0 });
    expect(await zeilen()).toMatchObject([{ status: "uebertragen", attempts: 2 }]);
    expect((await ablage.archiveTargetOverview()).failed).toEqual([]);
  });

  it("wiederholt beim Anstoß nach einem Eingang keine Fehlschläge, damit viele Uploads die Versuche nicht aufbrauchen", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await beleg("erster");
    archiv.queue.push({ status: 503 });
    await lauf.deliverDocuments(actor);
    await beleg("zweiter");
    ablage.deliverSoon();
    await vi.waitFor(() => expect(gesendet()).toEqual(["erster.pdf", "zweiter.pdf"]), { timeout: 10_000 });
    expect(await zeilen()).toMatchObject([
      { status: "fehler", attempts: 1 },
      { status: "uebertragen", attempts: 1 },
    ]);
  });

  it("meldet eine fehlende Datei als Fehlschlag und schickt die übrigen", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id, bytes } = await beleg("weg");
    await beleg("da");
    await removeFile(sha(bytes));
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 1, fehler: 1 });
    expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "fehler", error: "Datei fehlt im Dokumentenspeicher oder ist beschädigt" });
  });

  it("schickt nach dem Löschen eines Belegs dieselbe Datei nicht noch einmal und vergisst offene Fehlschläge", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id } = await beleg("geloescht");
    await lauf.deliverDocuments(actor);
    await belege.deleteDocument(actor, id);
    await beleg("geloescht");
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(archiv.received).toHaveLength(1);

    const offen = await beleg("offen");
    archiv.queue.push({ status: 500 });
    await lauf.deliverDocuments(actor);
    await belege.deleteDocument(actor, offen.id);
    expect((await ablage.archiveTargetOverview()).failed).toEqual([]);
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
  });

  it("schickt Bescheide aus dem Postfach, aber keine Testdaten", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const [request] = await sql`insert into postfach_requests (art, test, ok, code, message, request_xml, response_xml, server_response_xml)
      values ('anfrage', false, true, 0, '', '', '', '') returning id`;
    for (const [name, test] of [
      ["bescheid", false],
      ["testbescheid", true],
    ] as const) {
      const bytes = pdf(name);
      await storeFile(bytes);
      await sql`insert into postfach_documents (referenz_id, bereitstellung_id, datenart, veranlagungszeitraum, steuernummer, bescheiddatum,
          dateibezeichnung, mime_type, filename, sha256, size, test, request_id)
        values (${name}, 'b1', 'ESt', '2025', '198/113/10010', '2026-05-04', 'Bescheid', 'application/pdf', ${`${name}.pdf`}, ${sha(bytes)},
          ${bytes.byteLength}, ${test}, ${request!.id})`;
    }
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 1, fehler: 0 });
    expect(gesendet()).toEqual(["bescheid.pdf"]);
    expect(archiv.received[0]!.fields.titel).toBe("Bescheid|||bescheid.pdf");
  });

  it("schickt den Vertrag eines Dauerbelegs einmal, nicht je erzeugtem Beleg", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await belege.createDauerbeleg(
      actor,
      {
        name: "Büromiete",
        supplierName: "Hafen Immobilien GmbH",
        supplierUstId: "",
        reference: "MV-1",
        payment: "bank",
        amounts: [{ category: "miete", taxRate: 1900, net: 10_000, tax: 1_900 }],
        taxShown: true,
        note: "",
        recurrence: "P1M",
        nextDate: "2026-08-31",
        endDate: null,
        dueDays: 3,
      },
      { bytes: pdf("mietvertrag"), filename: "mietvertrag.pdf" },
    );
    await belege.runDueDauerbelege("2026-10-05");
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["mietvertrag.pdf"]);
    expect(archiv.received[0]!.fields.titel).toBe("Vertrag|MV-1|Hafen Immobilien GmbH|mietvertrag.pdf");
  });

  it("schickt einen ausgetauschten Vertrag beim Speichern, ohne auf den nächsten Beleg zu warten", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const miete = {
      name: "Büromiete",
      supplierName: "Hafen Immobilien GmbH",
      supplierUstId: "",
      reference: "MV-1",
      payment: "bank" as const,
      amounts: [{ category: "miete" as const, taxRate: 1900 as const, net: 10_000, tax: 1_900 }],
      taxShown: true,
      note: "",
      recurrence: "P1M" as const,
      nextDate: "2026-08-31",
      endDate: null,
      dueDays: 3,
    };
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("alter-vertrag"), filename: "alter-vertrag.pdf" });
    await ablage.saveArchiveTarget(actor, ziel());
    await belege.updateDauerbeleg(actor, vorlage.id, miete, { bytes: pdf("neuer-vertrag"), filename: "neuer-vertrag.pdf" });
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["neuer-vertrag.pdf"]);
  });

  it("schickt einen Vertrag aus dem Bestand auch nicht über die Belege, die danach aus ihm entstehen", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    await belege.createDauerbeleg(
      actor,
      {
        name: "Büromiete",
        supplierName: "Hafen Immobilien GmbH",
        supplierUstId: "",
        reference: "MV-1",
        payment: "bank",
        amounts: [{ category: "miete", taxRate: 1900, net: 10_000, tax: 1_900 }],
        taxShown: true,
        note: "",
        recurrence: "P1M",
        nextDate: "2026-08-31",
        endDate: null,
        dueDays: 3,
      },
      { bytes: pdf("bestand"), filename: "bestand.pdf" },
    );
    await ablage.saveArchiveTarget(actor, ziel());
    await belege.runDueDauerbelege("2026-09-05");
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
  });

  it("schickt Anhänge an Rechnungen und Angeboten erst nach dem Festschreiben, auch nachgereichte", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const line = { description: "Beratung", quantity: 2000, unit: "Std." as const, unitPrice: 9500, taxRate: 1900 as const };
    const rechnung = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-10-02",
      serviceFrom: "2026-09-01",
      serviceTo: "2026-09-30",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [line],
    });
    await invoices.addInvoiceAttachment(actor, rechnung.id, { bytes: pdf("stundenzettel"), filename: "stundenzettel.pdf" });
    const angebot = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-10-01",
      validUntil: "2099-12-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [line],
    });
    await invoices.addQuoteAttachment(actor, angebot.id, { bytes: pdf("agb"), filename: "agb.pdf" });
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 0 });

    const final = await invoices.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    await invoices.finalizeQuote(actor, angebot.id);
    await invoices.addPostInvoiceAttachment(actor, rechnung.id, { bytes: pdf("abnahme"), filename: "abnahme.pdf" });
    await lauf.deliverDocuments(actor);
    expect(
      archiv.received
        .map((r) => r.files.datei!.name)
        .filter((n) => !n.startsWith("Rechnung-"))
        .sort(),
    ).toEqual(["abnahme.pdf", "agb.pdf", "stundenzettel.pdf"]);
    const titel = archiv.received.find((r) => r.files.datei!.name === "stundenzettel.pdf")!.fields.titel;
    expect(titel).toBe(`Anhang|${final.number}|Nordwerk Software GmbH|stundenzettel.pdf`);
  });

  it("schickt eine Datei, die schon mit der Rechnung im Archiv liegt, nicht noch einmal als Beleg", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const bytes = pdf("eigene-rechnung");
    await storeFile(bytes);
    await sql`insert into archive_deliveries (url, filename, sha256, status, attempts, delivered_at)
      values (${archiv.url}, 'x.pdf', ${sha(bytes)}, 'uebertragen', 1, now())`;
    const { id } = await beleg("eigene-rechnung");
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "uebertragen" });
  });

  it("schickt eine Rechnung, deren Datei schon als Beleg im Archiv liegt, nicht noch einmal und zeigt sie als übertragen", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { bytes } = await beleg("fremdrechnung");
    await lauf.deliverDocuments(actor);
    const angaben = {
      art: "gutschrift" as const,
      contactId,
      number: "GS-2026-12",
      issueDate: "2026-10-02",
      taxTreatment: "regulaer" as const,
      serviceFrom: "2026-09-01",
      serviceTo: "2026-09-30",
      taxes: [{ rate: 1900 as const, net: 10_000, tax: 1_900 }],
    };
    await invoices.adoptForeignInvoice(actor, angaben, bytes, kleinunternehmerStand);
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
    expect(archiv.received).toHaveLength(1);
    const [zeile] = await sql`select id, status, locked_at, lexoffice_voucher_id from invoices`;
    const stand = await ablage.deliveryForInvoice({ id: zeile!.id, status: zeile!.status, lockedAt: zeile!.locked_at, lexofficeVoucherId: null });
    expect(stand).toMatchObject({ status: "uebertragen", link: "https://archiv.example/dokumente/4711" });
  });

  it("beginnt bei einer neuen Adresse auch für Eingangsdokumente neu", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await beleg("alt");
    await ablage.saveArchiveTarget(actor, ziel({ url: `${archiv.url}?neu=1` }));
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 0 });
  });

  it("meldet das Einschalten als Änderung des Ziels, das Ausschalten nicht", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    expect(await ablage.archiveTargetChanged(ziel())).toBe(true);
    await ablage.saveArchiveTarget(actor, ziel());
    expect(await ablage.archiveTargetChanged(ziel())).toBe(false);
    expect(await ablage.archiveTargetChanged(ziel({ incoming: false }))).toBe(false);
    // Wieder einschalten schickt auch die Pause nach: erneut mit frischer Anmeldung
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    expect(await ablage.archiveTargetChanged(ziel())).toBe(true);
  });
});
