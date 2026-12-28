/*
 * Angriffe über den Firmennamen im Dateinamen der Verkaufsbelege (#2535). Er kommt aus den Firmendaten oder der Übernahme
 * der Einstellungen und darf keine Header, keine MIME-Teile und keine Formularfelder einschleusen, keinen Pfad bilden, die
 * Endung nicht ändern und den Namen nicht über 200 Byte treiben.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { companyFilename, invoiceFilename } from "@haben/dokumente";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: async () => ({ role: "inhaber" }), requireUser: async () => ({ id: "test-user", role: "inhaber" }) }));

const bytes = (text: string) => new TextEncoder().encode(text).length;

const BOESE: [string, string][] = [
  ["Header und Anführungszeichen", 'Evil"\r\nBcc: angreifer@example.com\r\n\r\n; filename="x.exe'],
  ["Pfad nach oben", "../../../etc/passwd"],
  ["Pfad nach Windows-Art", "..\\..\\Windows\\System32\\evil"],
  ["doppelte Endung", "Rechnung.pdf.exe"],
  ["reservierter Name", "CON"],
  ["Parameter und Kodierungen", "a;b=c'd%0d%0a%22%2F{kunde}=?utf-8?B?eA==?=&e"],
  ["Nicht-ASCII", "Müller & Söhne — «Ärger» GmbH 🏗️"],
  ["nur Sonderzeichen", '///\\\\::**??""<<>>||'],
  ["nur Punkte", ".."],
  ["Steuer- und Richtungszeichen", "a\u0001b\u001bc\u007fd\u0085e\u202Egnp.exe\u2066f\u2028g"],
  ["200 Zeichen Kanji", "漢".repeat(200)],
  ["200 Einheiten Emoji-Familien", "👨‍👩‍👧‍👦".repeat(18)],
  ["ein einziges riesiges Zeichen", `a${"\u0301".repeat(199)}`],
];

describe("Angriff auf den Dateinamen (reine Logik)", () => {
  it.each(BOESE)("%s: kein Pfad, kein Zeilenumbruch, Endung bleibt, höchstens 200 Byte", (_, company) => {
    for (const extension of ["pdf", "xml"] as const) {
      const name = companyFilename("Rechnung-RE-2026-001", company, extension);
      expect(name).toMatch(/^Rechnung-RE-2026-001/);
      expect(name.endsWith(`.${extension}`)).toBe(true);
      expect(name).not.toMatch(/[\\/:*?"<>|\r\n\t]/);
      expect(bytes(name)).toBeLessThanOrEqual(200);
      // Kein halbes Surrogatpaar: encodeURIComponent würfe sonst beim Download
      expect(() => encodeURIComponent(name)).not.toThrow();
      expect(name).not.toMatch(/\p{Cs}/u);
    }
  });

  it("zwei Nummern ergeben auch bei überlangem Betrieb zwei Namen", () => {
    const company = "Ü".repeat(200);
    const namen = ["RE-2026-001", "RE-2026-002", "RE-2026-0010"].map((n) => companyFilename(`Rechnung-${n}`, company, "pdf"));
    expect(new Set(namen).size).toBe(3);
    const xml = invoiceFilename({ kind: "rechnung", number: "RE-2026-001", language: "de", format: "xrechnung-ubl", seller: { name: company } }, "xml");
    expect(xml).toContain("-ubl-");
    expect(xml.endsWith(".xml")).toBe(true);
  });

  it("ein riesiger Firmenname legt den Dienst nicht lahm", () => {
    const start = performance.now();
    companyFilename("Rechnung-1", "a".repeat(5_000_000), "pdf");
    companyFilename("Rechnung-1", `a${"\u0301".repeat(1_000_000)}`, "pdf");
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe.skipIf(!testDatabaseUrl)("Angriff auf den Dateinamen (Download, E-Mail, Archiv)", () => {
  let sql: postgres.Sql;
  let invoiceMail: typeof import("./invoice-mail.ts");
  let mail: typeof import("../mail/mail.ts");
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let dunning: typeof import("./dunning.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let company: typeof import("../stammdaten/company.ts");
  let ablage: typeof import("../ablage/index.ts");
  let lauf: typeof import("../ablage/lauf.ts");
  let archiv: Server;
  let archivUrl: string;
  const anfragen: { type: string; body: Buffer }[] = [];
  const mails: Buffer[] = [];
  const actor = "test-user";
  let contactId: string;
  const lines = [{ description: "Beratung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }];

  beforeAll(async () => {
    sql = await setupTestDb();
    invoiceMail = await import("./invoice-mail.ts");
    mail = await import("../mail/mail.ts");
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    dunning = await import("./dunning.ts");
    contacts = await import("../stammdaten/contacts.ts");
    company = await import("../stammdaten/company.ts");
    ablage = await import("../ablage/index.ts");
    lauf = await import("../ablage/lauf.ts");
    // Die fertige Nachricht, wie nodemailer sie auf die Leitung gäbe
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
      return {
        sendMail: async (message) => {
          const info = await transport.sendMail(message as Parameters<typeof transport.sendMail>[0]);
          mails.push((info as unknown as { message: Buffer }).message);
        },
      };
    });
    archiv = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (c: Buffer) => chunks.push(c));
      request.on("end", () => {
        anfragen.push({ type: request.headers["content-type"] ?? "", body: Buffer.concat(chunks) });
        response.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => archiv.listen(0, "127.0.0.1", resolve));
    archivUrl = `http://127.0.0.1:${(archiv.address() as AddressInfo).port}/upload`;
  }, 30_000);

  afterAll(async () => {
    archiv?.close();
    await sql?.end();
  });

  beforeEach(async () => {
    mails.length = 0;
    anfragen.length = 0;
    await leeren(sql)`truncate archive_deliveries, archive_target, seals, audit_log, mail_log, mail_settings, dunnings, quote_lines, quotes,
      quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const contact = await contacts.createContact(actor, {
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
  }, 30_000);

  async function disposition(routeModul: string, params: Record<string, string>) {
    const { Route } = (await import(/* @vite-ignore */ routeModul)) as { Route: { options: { server?: unknown } } };
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<string>) => Promise<Response> } };
    const response = await handlers.GET({ request: new Request("http://localhost/x?download"), params });
    expect(response.status).toBe(200);
    return response.headers.get("Content-Disposition")!;
  }

  // Der Name geht so durch die Prüfung der Firmendaten, wie er hier steht (getrimmt, höchstens 200 Zeichen)
  it.each(BOESE)(
    "%s: Download, E-Mail und Archiv bleiben je ein sauberer Name",
    async (_, boese) => {
      const name = company.companySchema.shape.name.parse(boese);
      await sql`update company set name = ${name}`;
      await ablage.saveArchiveTarget(actor, {
        url: archivUrl,
        fileField: "datei",
        headerName: "Authorization",
        headerValue: "Bearer archiv_geheim_1",
        fields: [{ name: "pfad", value: "ablage/{datum}/{dateiname}" }],
        file: "original",
        linkTemplate: "",
        enabled: true,
      });
      const draft = await invoices.createDraft(actor, {
        contactId,
        issueDate: "2026-09-01",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "xrechnung-cii",
        note: "",
        lines,
      });
      const invoice = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      const erwartet = [
        invoiceFilename(invoice as Parameters<typeof invoiceFilename>[0], "pdf"),
        invoiceFilename(invoice as Parameters<typeof invoiceFilename>[0], "xml"),
      ];

      // Download
      for (const [i, datei] of ["pdf", "xml"].entries()) {
        const header = await disposition("../../../routes/api/rechnung/$id.$datei.ts", { id: invoice.id, datei });
        expect(header).toMatch(/^attachment; filename\*=UTF-8''[A-Za-z0-9\-._~!%]+$/);
        expect(decodeURIComponent(header.split("''")[1]!)).toBe(erwartet[i]);
      }

      // E-Mail: dieselben Kopfzeilen, keine zusätzlichen Empfänger, genau PDF und XML
      const prepared = await invoiceMail.invoiceMailDraft(invoice.id);
      expect((await invoiceMail.sendInvoiceMail(actor, invoice.id, { to: prepared.to, subject: prepared.subject, body: prepared.body })).ok).toBe(true);
      const parsed = await simpleParser(mails[0]!);
      expect(parsed.bcc).toBeUndefined();
      expect(parsed.cc).toBeUndefined();
      expect([...parsed.headers.keys()]).not.toContain("x-injected");
      expect(parsed.attachments.map((a) => a.filename)).toEqual(erwartet);
      expect(parsed.attachments.map((a) => a.contentType)).toEqual(["application/pdf", "application/xml"]);
      // Nur die Kopfzeilen der Nachricht: Im Text steht der Firmenname als Signatur, das ist keine Kopfzeile
      expect(mails[0]!.toString("latin1").split("\r\n\r\n")[0]).not.toMatch(/^(Bcc|Cc):/im);

      // Archiv: genau eine Datei, ein Zusatzfeld, der Platzhalter bleibt ein Pfadsegment
      expect((await lauf.deliverDocuments(actor, true)).uebertragen).toBe(1);
      const [anfrage] = anfragen;
      const form = await new Response(new Uint8Array(anfrage!.body), { headers: { "content-type": anfrage!.type } }).formData();
      expect([...form.keys()].sort()).toEqual(["datei", "pfad"]);
      const file = form.get("datei") as File;
      const xmlName = invoiceFilename({ ...(invoice as Parameters<typeof invoiceFilename>[0]), language: "de" }, "xml");
      expect(file.name).toBe(xmlName);
      expect((form.get("pfad") as string).split("/")).toEqual(["ablage", "2026-09-01", xmlName]);
      const kopf = anfrage!.body
        .toString("utf8")
        .split("\r\n")
        .filter((z) => z.startsWith("Content-Disposition:"));
      expect(kopf).toHaveLength(2);
    },
    30_000,
  );

  it("Angebot und Mahnung: Download und Anhang nennen denselben, sauberen Namen", async () => {
    await sql`update company set name = ${'Evil"\r\nBcc: angreifer@example.com/../x'}`;
    const angebot = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-09-01",
      validUntil: "2026-09-30",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
    });
    const quote = await quotes.finalizeQuote(actor, angebot.id);
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
    });
    const invoice = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const mahnung = await dunning.createDunning(
      actor,
      { invoiceId: invoice.id, level: 1, dueDate: "2026-10-25", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
      "2026-10-15",
    );
    const qm = await invoiceMail.quoteMailDraft(quote.id);
    await invoiceMail.sendQuoteMail(actor, quote.id, { to: qm.to, subject: qm.subject, body: qm.body });
    const mm = await invoiceMail.dunningMailDraft(mahnung.id);
    await invoiceMail.sendDunningMail(actor, mahnung.id, { to: mm.to, subject: mm.subject, body: mm.body });
    for (const [i, [modul, id, erwartet]] of (
      [
        ["../../../routes/api/angebot/$id.ts", quote.id, qm.attachments[0]!],
        ["../../../routes/api/mahnung/$id.ts", mahnung.id, mm.attachments[0]!],
      ] as const
    ).entries()) {
      const header = await disposition(modul, { id });
      expect(header).toMatch(/^attachment; filename\*=UTF-8''[A-Za-z0-9\-._~!%]+$/);
      expect(decodeURIComponent(header.split("''")[1]!)).toBe(erwartet);
      const parsed = await simpleParser(mails[i]!);
      expect(parsed.bcc).toBeUndefined();
      expect(parsed.attachments.map((a) => a.filename)).toEqual([erwartet]);
      expect(erwartet).not.toMatch(/[\\/\r\n"]/);
    }
  }, 30_000);
});
