import { type OffeneRechnungenDocument, offeneRechnungenPdfData } from "@haben/dokumente";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { OutgoingMail } from "../mail/transport.ts";

const gesetzt = vi.hoisted(() => ({ blaetter: [] as OffeneRechnungenDocument[] }));
vi.mock("@haben/dokumente", async (importOriginal) => {
  const original = await importOriginal<typeof import("@haben/dokumente")>();
  return {
    ...original,
    buildOffeneRechnungenPdf: (doc: OffeneRechnungenDocument) => {
      gesetzt.blaetter.push(doc);
      return original.buildOffeneRechnungenPdf(doc);
    },
  };
});

/** Kleinstes PNG, daneben eines mit anderen Bytes für die zweite Marke */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PNG_STUDIO = Buffer.concat([PNG, Buffer.from("Studio")]);

const HEUTE = "2026-10-15";

describe.skipIf(!testDatabaseUrl)("Übersicht offener Rechnungen (Postgres, #4060)", () => {
  let offene: typeof import("./offene-rechnungen.ts");
  let versand: typeof import("./offene-rechnungen-mail.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let bank: typeof import("../bank/index.ts");
  let mail: typeof import("../mail/mail.ts");
  let sql: postgres.Sql;
  let kunde: string;
  let konto: string;
  const actor = "test-user";
  const gesendet: OutgoingMail[] = [];
  let postfachVoll = false;

  beforeAll(async () => {
    sql = await setupTestDb();
    offene = await import("./offene-rechnungen.ts");
    versand = await import("./offene-rechnungen-mail.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    stammdaten = await import("../stammdaten/index.ts");
    bank = await import("../bank/index.ts");
    mail = await import("../mail/mail.ts");
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: OutgoingMail) => {
          if (postfachVoll) throw new Error("Postfach voll");
          gesendet.push(message);
          return transport.sendMail(message);
        },
      };
    });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const kontakt = (name: string, felder: Record<string, unknown> = {}) =>
    contacts.createContact(actor, {
      kundennummer: "",
      name,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
      ...felder,
    } as never);

  async function entwurf(net: number, felder: Record<string, unknown> = {}) {
    return invoices.createDraft(actor, {
      contactId: kunde,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: net, taxRate: 1900 }],
      ...felder,
    } as never);
  }
  const rechnung = async (net: number, felder: Record<string, unknown> = {}) =>
    invoices.finalizeInvoice(actor, (await entwurf(net, felder)).id, kleinunternehmerStand);

  const zahlung = (invoiceId: string, amount: number, bookingDate = "2026-10-01") =>
    bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate,
      amount,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Zahlung",
      ziel: { kind: "invoice", invoiceId },
    });

  /** Offene Beträge des Kunden in der Rechnungsliste: die Vorgabe, der die Übersicht entsprechen muss */
  async function summeDerListe(contactId = kunde) {
    const liste = await invoices.listInvoices(HEUTE);
    return liste.filter((i) => i.contactId === contactId && i.status === "final").reduce((summe, i) => summe + i.open, 0);
  }

  beforeEach(async () => {
    gesendet.length = 0;
    gesetzt.blaetter.length = 0;
    postfachVoll = false;
    await leeren(sql)`truncate mail_log, mail_settings, dunnings, write_offs, allocations, bank_manual_entries, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters, contact_versions, contacts, company,
      letterhead_profiles, bankverbindungen cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    kunde = (await kontakt("Nordwerk Software GmbH", { kundennummer: "10001" })).id;
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" })).id;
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

  it("enthält genau die offenen Beträge der Rechnungsliste: ohne Entwurf, Bezahltes, Ausgebuchtes, Storniertes und andere Kunden", async () => {
    const teils = await rechnung(100_000);
    await zahlung(teils.id, 50_000);
    const spaeter = await rechnung(20_000, { issueDate: "2026-10-10", serviceTo: "2026-10-10" });
    const bezahlt = await rechnung(10_000);
    await zahlung(bezahlt.id, 11_900);
    const ausgebucht = await rechnung(5_000);
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: ausgebucht.id, date: "2026-10-02", amount: 5_950 });
    await invoices.cancelInvoice(actor, (await rechnung(7_000)).id, "2026-10-03");
    await entwurf(99_000);
    const anderer = (await kontakt("Alpenblick Media AG")).id;
    await rechnung(30_000, { contactId: anderer });

    const uebersicht = (await offene.offeneRechnungen(kunde, HEUTE))!;
    expect(uebersicht.rechnungen.map((r) => ({ id: r.id, gross: r.gross, open: r.open, ueberfaellig: r.ueberfaellig }))).toEqual([
      { id: teils.id, gross: 119_000, open: 69_000, ueberfaellig: true },
      { id: spaeter.id, gross: 23_800, open: 23_800, ueberfaellig: false },
    ]);
    expect(uebersicht.summen).toEqual([{ waehrung: "EUR", offen: 92_800 }]);
    expect(await summeDerListe()).toBe(92_800);
  });

  it("rechnet Korrekturen und die Erstattung aus dem Storno einer bezahlten Rechnung mit, wie die Liste", async () => {
    const offen = await rechnung(100_000);
    const korrektur = await invoices.createCorrection(actor, offen.id, "2026-10-05");
    await invoices.updateDraft(actor, korrektur.id, {
      contactId: kunde,
      issueDate: "2026-10-05",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 0,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: -1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
    } as never);
    const fertig = await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const bezahlt = await rechnung(20_000);
    await zahlung(bezahlt.id, 23_800);
    const storno = await invoices.cancelInvoice(actor, bezahlt.id, "2026-10-06");

    const uebersicht = (await offene.offeneRechnungen(kunde, HEUTE))!;
    expect(uebersicht.rechnungen.map((r) => [r.kind, r.number, r.open, r.zuRechnung, r.ueberfaellig])).toEqual([
      ["rechnung", offen.number, 119_000, null, true],
      ["korrektur", fertig.number, -11_900, offen.number, false],
      ["storno", storno.number, -23_800, bezahlt.number, false],
    ]);
    expect(uebersicht.summen).toEqual([{ waehrung: "EUR", offen: 83_300 }]);
    expect(await summeDerListe()).toBe(83_300);
  });

  it("nennt Fremdwährung in der Währung der Rechnung mit eigener Summe, nach einer Teilzahlung im Verhältnis", async () => {
    kunde = (await kontakt("Harbour Design Inc.", { land: "US", plz: "10001", ort: "New York" })).id;
    const ohneSteuer = (net: number) => ({
      taxTreatment: "drittland",
      lines: [{ description: "Design review", quantity: 1000, unit: "Psch.", unitPrice: net, taxRate: 0 }],
    });
    await rechnung(119_000, ohneSteuer(119_000));
    const usd = await rechnung(320_000, {
      ...ohneSteuer(320_000),
      currency: "USD",
      exchangeRate: "1,16",
      exchangeRateDate: "2026-09-01",
    });
    expect(usd.gross).toBe(275_862);
    expect((await offene.offeneRechnungen(kunde, HEUTE))!.summen).toEqual([
      { waehrung: "EUR", offen: 119_000 },
      { waehrung: "USD", offen: 320_000 },
    ]);
    // Fremdwährung lässt sich nicht von Hand eintragen, nur einem Umsatz vom Konto zuordnen
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, 'usd.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [umsatz] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto}, ${imp!.id}, '2026-10-01', 137931, 'Harbour Design Inc.', 'usd') returning id`;
    await bank.allocate(actor, { kind: "invoice", transactionId: umsatz!.id, invoiceId: usd.id, amount: 137_931 } as never);
    const uebersicht = (await offene.offeneRechnungen(kunde, HEUTE))!;
    // Haben führt den Rest nur in Euro zum Kurs der Rechnung, die Bank bucht zum Tageskurs: Der Rest in USD ist gerechnet
    expect(uebersicht.rechnungen.map((r) => [r.currency, r.gross, r.open, r.umgerechnet])).toEqual([
      ["EUR", 119_000, 119_000, false],
      ["USD", 320_000, 160_000, true],
    ]);
    expect(uebersicht.summen).toEqual([
      { waehrung: "EUR", offen: 119_000 },
      { waehrung: "USD", offen: 160_000 },
    ]);
  });

  it("nennt in der E-Mail kein Minus, wenn eine Korrektur die offenen Rechnungen übersteigt", async () => {
    const offen = await rechnung(10_000);
    const korrektur = await invoices.createCorrection(actor, offen.id, "2026-10-05");
    await invoices.updateDraft(actor, korrektur.id, {
      contactId: kunde,
      issueDate: "2026-10-05",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 0,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: -1000, unit: "Psch.", unitPrice: 9_000, taxRate: 1900 }],
    } as never);
    await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    await zahlung(offen.id, 5_000);
    const uebersicht = (await offene.offeneRechnungen(kunde, HEUTE))!;
    expect(uebersicht.summen).toEqual([{ waehrung: "EUR", offen: -3_810 }]);
    const entwurf = await versand.offeneRechnungenMailDraft(kunde, "", HEUTE);
    expect(entwurf.body).toContain("Offen sind insgesamt 0,00\u00a0€.");
  });

  it("gibt es nur mit offener Rechnung: nicht bei unbekanntem Kontakt, ohne Rechnung und bei bloßem Guthaben", async () => {
    expect(await offene.offeneRechnungen("00000000-0000-4000-8000-000000000000", HEUTE)).toBeNull();
    expect(await offene.offeneRechnungenPdf("00000000-0000-4000-8000-000000000000", HEUTE)).toBeNull();
    expect((await offene.offeneRechnungen(kunde, HEUTE))!.rechnungen).toEqual([]);
    expect(await offene.hatOffeneRechnungen(kunde, HEUTE)).toBe(false);
    await expect(offene.offeneRechnungenPdf(kunde, HEUTE)).rejects.toThrow(/keine Rechnung offen/);

    const bezahlt = await rechnung(20_000);
    expect(await offene.hatOffeneRechnungen(kunde, HEUTE)).toBe(true);
    await zahlung(bezahlt.id, 23_800);
    await invoices.cancelInvoice(actor, bezahlt.id, "2026-10-06");
    expect(await offene.hatOffeneRechnungen(kunde, HEUTE)).toBe(false);
    await expect(versand.sendOffeneRechnungenMail(actor, kunde, { to: "a@example.com", subject: "x", body: "y", stand: "" }, HEUTE)).rejects.toThrow(
      /keine Rechnung offen/,
    );
  });

  it("setzt das PDF mit heutigen Angaben des Kunden, seiner Sprache und seinem Markenprofil", async () => {
    await rechnung(100_000);
    const { pdf, filename } = (await offene.offeneRechnungenPdf(kunde, HEUTE))!;
    expect(Buffer.from(pdf.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(filename).toBe("Offene-Rechnungen-2026-10-15-Testfirma.pdf");
    expect(offeneRechnungenPdfData(gesetzt.blaetter[0]!)).toMatchObject({ recipient: ["Nordwerk Software GmbH", "Hafenstraße 5", "20457 Hamburg"] });

    const [profil] =
      await sql`insert into letterhead_profiles (name, is_default, settings, brand) values ('Marke', false, '{"accent":"#0f766e"}'::jsonb, 'Hafenmarke') returning id`;
    await sql`update contacts set name = 'Nordwerk Software AG', language = 'en', letterhead_profile_id = ${profil!.id} where id = ${kunde}`;
    expect((await offene.offeneRechnungenPdf(kunde, HEUTE))!.filename).toBe("Open-invoices-2026-10-15-Testfirma.pdf");
    expect(gesetzt.blaetter[1]).toMatchObject({ language: "en", accent: "#0f766e", buyer: { name: "Nordwerk Software AG" } });
  });

  it("schickt das PDF mit eigener Vorlage und auf Wunsch einzelnen Rechnungen und ändert weder Mahnstufe noch Buchung noch Rechnung", async () => {
    const erste = await rechnung(100_000);
    const zweite = await rechnung(20_000);
    const stand = async () =>
      JSON.stringify([
        await sql`select * from invoices order by number`,
        await sql`select * from journal_entries order by id`,
        await sql`select * from dunnings`,
        await sql`select * from invoice_number_counters`,
        (await invoices.overdueInvoices(HEUTE)).map((o) => [o.id, o.nextLevel, o.lastDunning]),
      ]);
    const vorher = await stand();

    expect(await versand.uebersichtGesendet(kunde)).toBe(false);
    const entwurfMail = (await versand.offeneRechnungenMailDraft(kunde, "Max Muster", HEUTE))!;
    expect(entwurfMail).toMatchObject({
      to: "buchhaltung@nordwerk.example",
      subject: "Übersicht offener Rechnungen von Testfirma",
      attachments: ["Offene-Rechnungen-2026-10-15-Testfirma.pdf"],
      configured: true,
    });
    expect(entwurfMail.body.replaceAll("\u00a0", " ")).toContain("Stand 15.10.2026");
    expect(entwurfMail.body.replaceAll("\u00a0", " ")).toContain("1.428,00 €");
    expect(entwurfMail.extraAttachments.map((a) => [a.id, a.filename])).toEqual([
      [erste.id, `Rechnung-${erste.number}-Testfirma.pdf`],
      [zweite.id, `Rechnung-${zweite.number}-Testfirma.pdf`],
    ]);

    const { to, subject, body } = entwurfMail;
    const ergebnis = await versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, attachmentIds: [zweite.id], stand: entwurfMail.stand }, HEUTE);
    expect(ergebnis).toEqual({ ok: true, error: null, sentFolderError: null });
    const dateien = ["Offene-Rechnungen-2026-10-15-Testfirma.pdf", `Rechnung-${zweite.number}-Testfirma.pdf`];
    expect(gesendet[0]!.attachments!.map((a) => a.filename)).toEqual(dateien);
    expect(await stand()).toBe(vorher);

    // Im E-Mail-Protokoll am Kunden, nicht an einer Rechnung: Deren Versandverlauf bleibt, wie er ist
    const [protokoll] = await sql`select kind, contact_id, invoice_id, dunning_id, recipient, ok, attachments from mail_log`;
    expect(protokoll).toEqual({ kind: "uebersicht", contact_id: kunde, invoice_id: null, dunning_id: null, recipient: to, ok: true, attachments: dateien });
    expect(await versand.mailsForContact(kunde)).toMatchObject([{ recipient: to, subject, ok: true, attachments: dateien }]);
    expect(await versand.uebersichtGesendet(kunde)).toBe(true);
    expect((await mail.lastMails())[0]).toMatchObject({ kind: "uebersicht" });
    expect(await invoices.mailsForInvoice(zweite.id)).toEqual([]);
  });

  it("nimmt nur Rechnungen aus der Übersicht als Anhang und nichts, was sich seit dem Öffnen geändert hat", async () => {
    const offen = await rechnung(100_000);
    const anderer = (await kontakt("Alpenblick Media AG")).id;
    const fremd = await rechnung(30_000, { contactId: anderer });
    const { to, subject, body, stand } = (await versand.offeneRechnungenMailDraft(kunde, "", HEUTE))!;
    const senden = (felder: object) => versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, stand, ...felder }, HEUTE);
    await expect(senden({ attachmentIds: [fremd.id] })).rejects.toThrow(/steht nicht in der Übersicht/);

    await zahlung(offen.id, 50_000);
    await expect(senden({})).rejects.toThrow(/haben sich seit dem Öffnen geändert/);
    expect(gesendet).toEqual([]);
    expect(await sql`select id from mail_log`).toEqual([]);
  });

  it("sendet am nächsten Tag nicht mit dem Text von gestern", async () => {
    await rechnung(100_000);
    const { to, subject, body, stand } = (await versand.offeneRechnungenMailDraft(kunde, "", HEUTE))!;
    await expect(versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, stand }, "2026-10-16")).rejects.toThrow(/seit dem Öffnen geändert/);
    expect(gesendet).toEqual([]);
  });

  it("geht unter dem Absender der Marke des Kunden an seine Buchhaltung, mit Kopie an die Marke, ihrer Signatur samt Logo und den Pflichtangaben der GmbH", async () => {
    await sql`update company set name = 'Testfirma GmbH', rechtsform = 'gmbh', sitz = 'Regensburg', registergericht = 'Amtsgericht Regensburg',
      registernummer = 'HRB 12345', geschaeftsfuehrer = '["Max Muster"]'`;
    const marke = { name: "Studio", brand: "Muster Studio", email: "kontakt@studio.example", phone: "", website: "", bankverbindungId: null };
    const studio = await stammdaten.markenprofilAnlegen(actor, marke);
    await stammdaten.markenAbsenderSpeichern(actor, studio, { mailFromAddress: "hallo@studio.example", mailFromName: "Muster Studio", mailReplyTo: "" });
    await stammdaten.saveLogo(actor, PNG);
    await stammdaten.saveLogo(actor, PNG_STUDIO, studio);
    await mail.saveMailSignature(actor, { signature: "Deine Testfirma", signatureLogo: true, marken: [{ id: studio, signature: "Dein Studio" }] });
    const adressen = [
      { art: "email", zweck: "e-rechnung", wert: "xrechnung@nordwerk.example" },
      { art: "email", zweck: "buchhaltung", wert: "zahlungen@nordwerk.example" },
    ];
    await sql`update contacts set letterhead_profile_id = ${studio}, kommunikation = ${JSON.stringify(adressen)}::text::jsonb where id = ${kunde}`;
    await rechnung(100_000);
    const { to, subject, body, stand, absender, signature, signaturTeile } = await versand.offeneRechnungenMailDraft(kunde, "", HEUTE);
    expect({ to, absender }).toEqual({ to: "zahlungen@nordwerk.example", absender: "Muster Studio <hallo@studio.example>" });
    await versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, stand, copyToMe: true }, HEUTE);
    expect(gesendet).toMatchObject([{ from: { name: "Muster Studio", address: "hallo@studio.example" }, bcc: "hallo@studio.example" }]);
    // Vorschau und E-Mail tragen denselben Fuß
    expect(signaturTeile).toEqual({ eigene: true, logo: true, pflichtangaben: true });
    expect(signature).toMatch(/^-- \nDein Studio\n\nTestfirma GmbH\n.*HRB 12345/s);
    const [{ text, html, attachments }] = gesendet as [OutgoingMail];
    expect(text).toBe(`${body}\n\n${signature}`);
    // Das Logo der Marke steckt im HTML-Teil; angehängt und protokolliert ist nur die Übersicht. Den Inhalt macht der JSON-Transport zu Base64
    const [blatt, logo, ...weitere] = attachments!;
    expect(weitere).toEqual([]);
    expect(logo!.content).toBe(PNG_STUDIO.toString("base64"));
    expect(html).toContain(`<img src="cid:${logo!.cid}" alt="Muster Studio"`);
    expect(html).toContain("<p>Dein Studio</p>");
    expect(blatt!.filename).toBe("Offene-Rechnungen-2026-10-15-Testfirma-GmbH.pdf");
    expect(await versand.mailsForContact(kunde)).toMatchObject([{ ok: true, attachments: [blatt!.filename] }]);
  });

  it("schreibt in der Sprache des Kunden und nennt je Währung einen Betrag und die Zahl der offenen Rechnungen", async () => {
    await sql`update contacts set language = 'en', land = 'US' where id = ${kunde}`;
    const ohneSteuer = { taxTreatment: "drittland", lines: [{ description: "Review", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 0 }] };
    await rechnung(0, ohneSteuer);
    await rechnung(0, { ...ohneSteuer, currency: "USD", exchangeRate: "1,16", exchangeRateDate: "2026-09-01" });
    await sql`update mail_settings set templates = ${JSON.stringify({ "uebersicht:en": { subject: "{anzahl} open for {kunde}", body: "" } })}::text::jsonb`;
    const { subject, body } = (await versand.offeneRechnungenMailDraft(kunde, "", HEUTE))!;
    expect(body.replaceAll("\u00a0", " ")).toContain("The total amount due is €1,000.00 and USD 1,000.00.");
    expect(subject).toBe("2 open for Nordwerk Software GmbH");
  });

  it("hält einen gescheiterten Versand mit Grund im Protokoll fest", async () => {
    await rechnung(100_000);
    const { to, subject, body, stand } = (await versand.offeneRechnungenMailDraft(kunde, "", HEUTE))!;
    postfachVoll = true;
    expect(await versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, stand }, HEUTE)).toMatchObject({ ok: false });
    expect(await versand.mailsForContact(kunde)).toMatchObject([{ ok: false, error: expect.stringContaining("Postfach voll") }]);
  });

  it("zählt einen gescheiterten Versand nicht als gesendete Übersicht", async () => {
    await rechnung(100_000);
    const { to, subject, body, stand } = (await versand.offeneRechnungenMailDraft(kunde, "", HEUTE))!;
    postfachVoll = true;
    await versand.sendOffeneRechnungenMail(actor, kunde, { to, subject, body, stand }, HEUTE);
    expect(await versand.mailsForContact(kunde)).toMatchObject([{ ok: false }]);
    expect(await versand.uebersichtGesendet(kunde)).toBe(false);
  });

  it("nennt das Konto, das auf der Rechnung steht, auch wenn Firma und Kontakt heute ein anderes haben", async () => {
    const [objekt] = await sql<{ id: string }[]>`insert into bankverbindungen (bezeichnung, iban) values ('Objekt', 'DE02120300000000202051') returning id`;
    await rechnung(100_000, { bankverbindungId: objekt!.id });
    const blatt = async () => {
      await offene.offeneRechnungenPdf(kunde, HEUTE);
      return offeneRechnungenPdfData(gesetzt.blaetter.at(-1)!);
    };
    const eines = await blatt();
    expect(eines.notes[0]).toContain("DE02 1203 0000 0000 2020 51");
    expect(JSON.stringify(eines)).not.toContain("DE89");

    await rechnung(50_000);
    const zwei = await blatt();
    expect(zwei.rows.map((r) => r.hints.join(" "))).toEqual([expect.stringContaining("DE02 1203"), expect.stringContaining("DE89 3704")]);
    expect(zwei.notes[0]).toContain("das bei der Rechnung genannte Konto");
  });

  it("nennt nach einer Umbenennung der Firma den Inhaber, auf den das Konto der Rechnung lautet, mit BIC und Bank", async () => {
    await rechnung(100_000);
    await sql`update company set name = 'Testfirma Neu'`;
    await offene.offeneRechnungenPdf(kunde, HEUTE);
    const { notes, footer } = offeneRechnungenPdfData(gesetzt.blaetter.at(-1)!);
    expect(notes[0]).toContain("DE89 3704 0044 0532 0130 00 (BIC COBADEFFXXX, Kontoinhaber: Testfirma)");
    expect(footer[1]).toEqual(["Commerzbank", "Kontoinhaber Testfirma", "IBAN DE89 3704 0044 0532 0130 00", "BIC COBADEFFXXX"]);
  });

  it("nimmt für eine Rechnung ohne Konto das bevorzugte des Kunden", async () => {
    const [objekt] = await sql<{ id: string }[]>`insert into bankverbindungen (bezeichnung, iban) values ('Objekt', 'DE02120300000000202051') returning id`;
    await sql`update contacts set bankverbindung_id = ${objekt!.id} where id = ${kunde}`;
    await rechnung(100_000);
    const uebersicht = (await offene.offeneRechnungen(kunde, HEUTE))!;
    await offene.uebersichtBlatt({ ...uebersicht, rechnungen: uebersicht.rechnungen.map((r) => ({ ...r, konto: null })) });
    const data = offeneRechnungenPdfData(gesetzt.blaetter.at(-1)!);
    expect(data.notes[0]).toContain("DE02 1203 0000 0000 2020 51");
    expect(JSON.stringify(data)).not.toContain("DE89");
  });

  it("nennt den Zahlungsempfänger einer abgetretenen Rechnung und das Konto nur für die eigenen", async () => {
    await rechnung(100_000, { factoring: { name: "Muster Factoring GmbH", iban: "DE02120300000000202051", notice: "Die Forderung ist abgetreten." } });
    await offene.offeneRechnungenPdf(kunde, HEUTE);
    const data = offeneRechnungenPdfData(gesetzt.blaetter[0]!);
    expect(data.rows[0]!.hints).toEqual(["Zahlungsempfänger: Muster Factoring GmbH, IBAN DE02 1203 0000 0000 2020 51"]);
    expect(data.notes.join(" ")).not.toContain("IBAN");
  });
});
