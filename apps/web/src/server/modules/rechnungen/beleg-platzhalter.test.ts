import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { pdfOf } from "../../test-erzeugtes-pdf.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

function pdfText(pdf: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-briefpapier-final-pdf-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    return execFileSync("pdftotext", [join(dir, "beleg.pdf"), "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Platzhalter in Einleitung und Hinweis (#1334): im Entwurf als Text, beim Festschreiben aufgelöst in Rechnung, PDF und XML
describe.skipIf(!testDatabaseUrl)("Platzhalter in Einleitung und Hinweis (Postgres, #1334)", () => {
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";
  const kunde = {
    kundennummer: "10001",
    name: "Nordwerk Software GmbH",
    strasse: "Hafenstraße 5",
    plz: "20457",
    ort: "Hamburg",
    land: "DE",
    email: "kunde@example.com",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
  };

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    confirmations = await import("./order-confirmations.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate mail_log, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_persons, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    const contact = await contacts.createContact(actor, kunde);
    contactId = contact.id;
  });

  const zeile = { description: "Wartung", quantity: 1000, unit: "Psch." as const, unitPrice: 10_000, taxRate: 1900 as const };
  const einleitung = "Leistungen {leistungszeitraum} für {kunde}:";
  const hinweis = "Bitte {betrag} bis {faellig} auf {iban} (BIC {bic}) mit {art} {nummer} vom {datum} überweisen. {unbekannt} bleibt.";

  it("löst die Platzhalter beim Festschreiben einer Rechnung auf; Rechnung, PDF und XML tragen die Werte", async () => {
    const entwurf = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      serviceFrom: "2026-10-01",
      serviceTo: "2026-10-31",
      paymentTermDays: 14,
      format: "zugferd",
      intro: einleitung,
      note: hinweis,
      lines: [zeile],
    });
    // Im Entwurf bleiben die Platzhalter stehen
    expect((await sql`select intro, note from invoices where id = ${entwurf.id}`)[0]).toEqual({ intro: einleitung, note: hinweis });

    const rechnung = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    const erwartet = {
      intro: "Leistungen 01.10.2026 – 31.10.2026 für Nordwerk Software GmbH:",
      note: `Bitte 119,00 € bis 16.11.2026 auf DE89 3704 0044 0532 0130 00 (BIC COBADEFFXXX) mit Rechnung ${rechnung.number} vom 02.11.2026 überweisen. {unbekannt} bleibt.`,
    };
    expect({ intro: rechnung.intro, note: rechnung.note }).toEqual(erwartet);
    expect(rechnung.xml).toContain(`Rechnung ${rechnung.number} vom 02.11.2026`);
    expect(rechnung.xml).not.toContain("{nummer}");
  }, 60_000);

  it("behält Rechnungstext im fertigen PDF mit PDF-Briefpapier", async () => {
    const { renderInvoicePdf } = await import("@haben/dokumente");
    const { sampleDocument } = await import("../../../../../../packages/dokumente/src/samples.ts");
    const { removeBackground, saveBackground } = await import("../stammdaten/background.ts");
    await saveBackground(actor, renderInvoicePdf({ ...sampleDocument(), intro: "BRIEFPAPIER AUS TYPST" }));
    try {
      const draft = await invoices.createDraft(actor, {
        contactId,
        issueDate: "2026-11-02",
        serviceFrom: "2026-10-01",
        serviceTo: "2026-10-31",
        paymentTermDays: 14,
        format: "zugferd",
        intro: "RECHNUNG AUS TYPST",
        note: "",
        lines: [{ ...zeile, description: "RECHNUNG AUS TYPST" }],
      });
      const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      const text = pdfText(await pdfOf(final));
      expect(text).toContain("RECHNUNG AUS TYPST");
      expect(text).toContain("BRIEFPAPIER");
    } finally {
      await removeBackground(actor);
    }
  }, 60_000);

  it("löst sie beim Festschreiben eines Angebots auf, mit {gueltig}", async () => {
    const entwurf = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: "2026-12-01",
      serviceTo: null,
      intro: "{art} {nummer} für {kunde}, Leistung am {leistungszeitraum}:",
      note: "Gültig bis {gueltig}, Summe {betrag}.",
      lines: [zeile],
    });
    const angebot = await quotes.finalizeQuote(actor, entwurf.id);
    expect(angebot.intro).toBe(`Angebot ${angebot.number} für Nordwerk Software GmbH, Leistung am 01.12.2026:`);
    expect(angebot.note).toBe("Gültig bis 30.11.2026, Summe 119,00 €.");
  }, 60_000);

  // Persönliche Anrede (#3129): beim Festschreiben gilt die Anrede der gewählten Person am Entwurf
  it("löst {anrede} beim Festschreiben nach der gewählten Person auf: mit Anrede, ohne Anrede, ohne Person", async () => {
    const people = await import("../stammdaten/contact-persons.ts");
    const mara = await people.createContactPerson(actor, contactId, { name: "Mara Muster", anrede: "Sehr geehrte Frau Muster" });
    const jonas = await people.createContactPerson(actor, contactId, { name: "Frau Jonas Beispiel" });
    const festschreiben = async (contactPersonId: string | null) => {
      const entwurf = await invoices.createDraft(actor, {
        contactId,
        contactPersonId,
        issueDate: "2026-11-02",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        intro: "{anrede}, vielen Dank für Ihren Auftrag.",
        note: "{anrede}, {ansprechpartner}",
        lines: [zeile],
      });
      expect((await sql`select intro from invoices where id = ${entwurf.id}`)[0]?.intro).toBe("{anrede}, vielen Dank für Ihren Auftrag.");
      const rechnung = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
      return { rechnung, text: { intro: rechnung.intro, note: rechnung.note } };
    };

    const erste = await festschreiben(mara);
    expect(erste.text).toEqual({ intro: "Sehr geehrte Frau Muster, vielen Dank für Ihren Auftrag.", note: "Sehr geehrte Frau Muster, Mara Muster" });
    expect(erste.rechnung.xml).toContain("Sehr geehrte Frau Muster, vielen Dank für Ihren Auftrag.");
    expect(erste.rechnung.xml).not.toContain("{anrede}");
    expect((await festschreiben(jonas)).text).toEqual({ intro: "Guten Tag, vielen Dank für Ihren Auftrag.", note: "Guten Tag, Frau Jonas Beispiel" });
    expect((await festschreiben(null)).text).toEqual({ intro: "Guten Tag, vielen Dank für Ihren Auftrag.", note: "Guten Tag, " });

    // Eine spätere Änderung der Anrede lässt die festgeschriebene Rechnung, wie sie ist; eine Kopie bekommt wieder den Platzhalter
    await people.updateContactPerson(actor, mara, { name: "Mara Muster", anrede: "Hallo Mara" });
    expect((await sql`select intro from invoices where id = ${erste.rechnung.id}`)[0]?.intro).toBe("Sehr geehrte Frau Muster, vielen Dank für Ihren Auftrag.");
    expect((await invoices.copyInvoice(actor, erste.rechnung.id, "2026-12-01")).intro).toBe("{anrede}, vielen Dank für Ihren Auftrag.");
  }, 90_000);

  // Anrede am Kontakt (#3847): gilt nur, wenn am Beleg keine Person gewählt ist
  it("löst {anrede} beim Festschreiben ohne Person nach dem Kontakt auf; der Beleg behält sie, PDF-Daten und XML nennen sie nur im Text", async () => {
    const people = await import("../stammdaten/contact-persons.ts");
    await contacts.updateContact(actor, contactId, { ...kunde, anrede: "Sehr geehrte Frau Muster" });
    const jonas = await people.createContactPerson(actor, contactId, { name: "Jonas Beispiel" });
    const festschreiben = async (contactPersonId: string | null, intro: string) => {
      const entwurf = await invoices.createDraft(actor, {
        contactId,
        contactPersonId,
        issueDate: "2026-11-02",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        intro,
        note: "",
        lines: [zeile],
      });
      return invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    };

    const ohnePerson = await festschreiben(null, "{anrede}, vielen Dank.");
    expect(ohnePerson.intro).toBe("Sehr geehrte Frau Muster, vielen Dank.");
    expect(ohnePerson.buyer).toMatchObject({ anrede: "Sehr geehrte Frau Muster" });
    expect((await festschreiben(jonas, "{anrede}, vielen Dank.")).intro).toBe("Guten Tag, vielen Dank.");
    expect((await festschreiben(null, "Vielen Dank.")).xml).not.toContain("Sehr geehrte Frau Muster");

    const angebot = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "{anrede}, gerne bieten wir an:",
      note: "",
      lines: [zeile],
    });
    expect((await quotes.finalizeQuote(actor, angebot.id)).intro).toBe("Sehr geehrte Frau Muster, gerne bieten wir an:");

    // Geleert gilt wieder der neutrale Standard; die festgeschriebene Rechnung bleibt, wie sie ist
    await contacts.updateContact(actor, contactId, { ...kunde, anrede: "" });
    const danach = await festschreiben(null, "{anrede}, vielen Dank.");
    expect(danach.intro).toBe("Guten Tag, vielen Dank.");
    expect(danach.buyer).not.toHaveProperty("anrede");
    expect((await sql`select intro from invoices where id = ${ohnePerson.id}`)[0]?.intro).toBe("Sehr geehrte Frau Muster, vielen Dank.");
  }, 90_000);

  it("löst {anrede} beim Festschreiben eines Angebots auf", async () => {
    const people = await import("../stammdaten/contact-persons.ts");
    const mara = await people.createContactPerson(actor, contactId, { name: "Mara Muster", anrede: "Sehr geehrte Frau Muster" });
    const entwurf = await invoices.createQuoteDraft(actor, {
      contactId,
      contactPersonId: mara,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "{anrede}, gerne bieten wir an:",
      note: "",
      lines: [zeile],
    });
    expect((await quotes.finalizeQuote(actor, entwurf.id)).intro).toBe("Sehr geehrte Frau Muster, gerne bieten wir an:");
  }, 60_000);

  it.each([
    { fall: "geändert", damals: "Sehr geehrte Frau Muster", heute: "Sehr geehrte Frau Beispiel", erwartet: "Sehr geehrte Frau Beispiel" },
    { fall: "nachgetragen", damals: "", heute: "Sehr geehrte Frau Beispiel", erwartet: "Sehr geehrte Frau Beispiel" },
    { fall: "entfernt", damals: "Sehr geehrte Frau Muster", heute: "", erwartet: "Guten Tag" },
    {
      fall: "geändert, mit Person gilt deren",
      damals: "Sehr geehrte Frau Muster",
      heute: "Sehr geehrte Frau Beispiel",
      person: "Hallo Jonas",
      erwartet: "Hallo Jonas",
    },
  ])(
    "Auftragsbestätigung nennt Name und Anrede des Kontakts von heute: Anrede $fall (#3847)",
    async ({ damals, heute, person, erwartet }) => {
      const people = await import("../stammdaten/contact-persons.ts");
      await contacts.updateContact(actor, contactId, { ...kunde, name: "Erika Muster", anrede: damals });
      const entwurf = await invoices.createQuoteDraft(actor, {
        contactId,
        contactPersonId: person ? await people.createContactPerson(actor, contactId, { name: "Jonas Beispiel", anrede: person }) : null,
        issueDate: "2026-11-02",
        validUntil: "2026-11-30",
        serviceFrom: null,
        serviceTo: null,
        intro: "{anrede}, wie besprochen:",
        note: "",
        lines: [zeile],
      });
      const angebot = await invoices.finalizeQuote(actor, entwurf.id);
      await invoices.setQuoteDecision(actor, angebot.id, "angenommen");
      await sql`update quotes set decided_at = '2026-11-03T10:00:00+01:00' where id = ${angebot.id}`;
      await contacts.updateContact(actor, contactId, { ...kunde, name: "Erika Beispiel", anrede: heute });

      const { confirmation } = await confirmations.createOrderConfirmation(actor, { quoteId: angebot.id }, "2026-11-04", { id: crypto.randomUUID() });
      const [beleg] =
        await sql`select document #>> '{buyer,name}' as name, document ->> 'intro' as intro from order_confirmations where id = ${confirmation.id}`;
      expect({ ...beleg }).toEqual({ name: "Erika Beispiel", intro: `${erwartet}, wie besprochen:` });
    },
    60_000,
  );

  it("Kopie und Rechnung aus dem Angebot bekommen die Platzhalter, nicht die Werte des Originals", async () => {
    const entwurf = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      intro: "Ohne Platzhalter.",
      note: hinweis,
      lines: [zeile],
    });
    const rechnung = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    // Die Vorlage hält den Text mit Platzhaltern nur dort, wo etwas eingesetzt wurde
    expect((await sql`select intro_vorlage, note_vorlage from invoices where id = ${rechnung.id}`)[0]).toEqual({ intro_vorlage: "", note_vorlage: hinweis });
    const kopie = await invoices.copyInvoice(actor, rechnung.id, "2026-12-01");
    expect({ intro: kopie.intro, note: kopie.note }).toEqual({ intro: "Ohne Platzhalter.", note: hinweis });

    const angebotsEntwurf = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "Gemäß {art} {nummer}:",
      note: "",
      lines: [zeile],
    });
    const angebot = await quotes.finalizeQuote(actor, angebotsEntwurf.id);
    expect((await quotes.copyQuote(actor, angebot.id, "2026-12-01")).intro).toBe("Gemäß {art} {nummer}:");
    await invoices.setQuoteDecision(actor, angebot.id, "angenommen");
    const ausAngebot = await quotes.quoteToInvoice(actor, angebot.id, "2026-12-01");
    expect((await sql`select intro from invoices where id = ${ausAngebot.id}`)[0]?.intro).toBe("Gemäß {art} {nummer}:");
  }, 60_000);
});
