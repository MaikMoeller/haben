import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { storeFile } from "../../storage.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/** Ablage der Eingangsdokumente (#1859), Fälle am Rand: Austausch, Bestand, Pause, gleichzeitige Läufe und Anhalten */
describe.skipIf(!testDatabaseUrl)("Ablage der Eingangsdokumente: Fälle am Rand (Postgres)", () => {
  let ablage: typeof import("./index.ts");
  let lauf: typeof import("./lauf.ts");
  let anlegen: typeof import("../belege/beleg-anlegen.ts");
  let belege: typeof import("../belege/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let beendet: typeof import("../belege/dauerbeleg-beendet.ts");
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

  const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7\n% ${text}\n%%EOF\n`);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  /** Ohne den Anstoß nach dem Hochladen, damit die Zählung der Versuche feststeht */
  const beleg = async (text: string, reference: { externalSource: string; externalId: string } | null = null) => {
    const bytes = pdf(text);
    const { id } = await anlegen.insertDocument(actor, { bytes, filename: `${text}.pdf`, mimeType: "application/pdf", note: "", reference }, null);
    return { id, bytes };
  };
  const gesendet = () => archiv.received.map((r) => r.files.datei!.name).sort();

  beforeAll(async () => {
    sql = await setupTestDb();
    ablage = await import("./index.ts");
    lauf = await import("./lauf.ts");
    anlegen = await import("../belege/beleg-anlegen.ts");
    belege = await import("../belege/index.ts");
    beendet = await import("../belege/dauerbeleg-beendet.ts");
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

  it("schickt einen ausgetauschten Vertrag gleich beim Austauschen, ohne auf den stündlichen Lauf zu warten", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("alt"), filename: "alt.pdf" });
    await ablage.saveArchiveTarget(actor, ziel());
    await belege.updateDauerbeleg(actor, vorlage.id, miete, { bytes: pdf("neu"), filename: "neu.pdf" });
    await vi.waitFor(() => expect(gesendet()).toEqual(["neu.pdf"]), { timeout: 3_000 });
  });

  it("schickt auch den Vertrag, der an einem beendeten Dauerbeleg ausgetauscht wird", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("alt"), filename: "alt.pdf" });
    await belege.setDauerbelegStatus(actor, vorlage.id, "beenden", "2026-09-01");
    await ablage.saveArchiveTarget(actor, ziel());
    await beendet.beendetAendern(actor, vorlage.id, { file: { bytes: pdf("verlaengerung"), filename: "verlaengerung.pdf" } });
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["verlaengerung.pdf"]);
  });

  it("schickt einen Beleg aus dem Bestand nicht, wenn daraus nach dem Einschalten ein Dauerbeleg entsteht", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const { bytes } = await beleg("bestand");
    await ablage.saveArchiveTarget(actor, ziel());
    // Wie createDauerbelegAusBeleg: dieselbe Datei aus dem Speicher
    await belege.createDauerbeleg(actor, miete, { bytes, filename: "bestand.pdf" });
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual([]);
  });

  it("nennt den Zeitpunkt des letzten Fehlversuchs in den Einstellungen als gültiges Datum", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await beleg("zeit");
    archiv.queue.push({ status: 503 });
    const vorher = Date.now();
    await lauf.deliverDocuments(actor);
    const [eintrag] = (await ablage.archiveTargetOverview()).failed;
    expect(eintrag!.lastAttemptAt.getTime()).toBeGreaterThanOrEqual(vorher);
    expect(eintrag!.lastAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("vergisst den Fehlschlag am Beleg, sobald dieselbe Datei mit der Rechnung im Archiv liegt", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const { id, bytes } = await beleg("fremdrechnung");
    archiv.queue.push({ status: 503 });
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
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 1, fehler: 0 });
    expect(await ablage.deliveryForDocument(id)).toMatchObject({ status: "uebertragen" });
    expect((await ablage.archiveTargetOverview()).failed).toEqual([]);
  });

  it("schickt bei gleichzeitigen Läufen und Anstößen jede Datei einmal", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await Promise.all(["a", "b", "c"].map((name) => beleg(name)));
    ablage.deliverSoon();
    ablage.deliverSoon();
    const laeufe = [lauf.deliverDocuments(actor), lauf.deliverDocuments(actor, true)];
    await beleg("d");
    ablage.deliverSoon();
    await Promise.all(laeufe);
    await vi.waitFor(() => expect(gesendet()).toEqual(["a.pdf", "b.pdf", "c.pdf", "d.pdf"]), { timeout: 5_000 });
    await lauf.deliverDocuments(actor, true);
    expect(archiv.received).toHaveLength(4);
  });

  it("nimmt für {datum} den deutschen Kalendertag, im Sommer wie im Winter", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ fields: [{ name: "titel", value: "{datum}" }] }));
    await sql`update archive_target set incoming_since = '2026-01-01T00:00:00Z'`;
    const [request] = await sql`insert into postfach_requests (art, test, ok, code, message, request_xml, response_xml, server_response_xml)
      values ('anfrage', false, true, 0, '', '', '', '') returning id`;
    for (const [name, am] of [
      ["winter", "2026-01-31T23:30:00Z"],
      ["sommer", "2026-06-30T22:30:00Z"],
    ] as const) {
      const bytes = pdf(name);
      await storeFile(bytes);
      await sql`insert into postfach_documents (referenz_id, bereitstellung_id, datenart, veranlagungszeitraum, steuernummer, bescheiddatum,
          dateibezeichnung, mime_type, filename, sha256, size, test, request_id, fetched_at)
        values (${name}, 'b1', 'ESt', '2025', '198/113/10010', '2026-05-04', 'Bescheid', 'application/pdf', ${`${name}.pdf`}, ${sha(bytes)},
          ${bytes.byteLength}, false, ${request!.id}, ${am})`;
    }
    await lauf.deliverDocuments(actor);
    expect(archiv.received.map((r) => r.fields.titel)).toEqual(["2026-02-01", "2026-07-01"]);
  });

  it("holt nach einer Pause der ganzen Ablage nach, bei Rückkehr zur alten Adresse aber nichts aus der Zwischenzeit", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await ablage.saveArchiveTarget(actor, ziel({ enabled: false }));
    await beleg("pause");
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 0, fehler: 0 });
    await ablage.saveArchiveTarget(actor, ziel());
    expect(await lauf.deliverDocuments(actor)).toEqual({ uebertragen: 1, fehler: 0 });
    await ablage.saveArchiveTarget(actor, ziel({ url: `${archiv.url}?b=1` }));
    await beleg("zwischen");
    await ablage.saveArchiveTarget(actor, ziel());
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 0, fehler: 0 });
  });

  it("hört im laufenden Lauf auf, sobald die Eingangsdokumente ausgeschaltet sind", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    const namen = Array.from({ length: 30 }, (_, i) => `beleg-${i}`);
    for (const name of namen) await beleg(name);
    const laufend = lauf.deliverDocuments(actor);
    await vi.waitFor(() => expect(archiv.received.length).toBeGreaterThan(0), { interval: 1 });
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const beimAusschalten = archiv.received.length;
    expect(beimAusschalten).toBeLessThan(20);
    await laufend;
    // Ein gerade begonnener Versand darf noch zu Ende gehen
    expect(archiv.received.length).toBeLessThanOrEqual(beimAusschalten + 1);
  });
});
