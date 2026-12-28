import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { ContactInput } from "../stammdaten/index.ts";

/* Kundenart am Kontakt und ihr festgeschriebener Stand im Angebot (#781). Alle Daten sind erfunden. */

const kunde = (name: string, mehr: Partial<ContactInput> = {}): ContactInput => ({
  kundennummer: "",
  name,
  strasse: "Hauptstraße 1",
  plz: "72072",
  ort: "Tübingen",
  land: "DE",
  ustId: "",
  iban: "",
  leitwegId: "",
  defaultFormat: null,
  ...mehr,
});

describe.skipIf(!testDatabaseUrl)("Kundenart am Kontakt und im Angebot (Postgres, #781)", () => {
  let angebote: typeof import("./index.ts");
  let revisionen: typeof import("./quotes.ts");
  let kontakte: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    angebote = await import("./index.ts");
    revisionen = await import("./quotes.ts");
    kontakte = await import("../stammdaten/contacts.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate mail_log, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 21)`;
  });

  const anlegen = (name: string, mehr?: Partial<ContactInput>) => kontakte.createContact(actor, kontakte.contactSchema.parse(kunde(name, mehr)));
  const aendern = (id: string, name: string, mehr: Partial<ContactInput>) => kontakte.updateContact(actor, id, kontakte.contactSchema.parse(kunde(name, mehr)));
  const entwurf = (contactId: string) => ({
    contactId,
    issueDate: "2026-10-01",
    validUntil: "2026-10-31",
    serviceFrom: "2026-11-01",
    serviceTo: "2026-11-30",
    note: "",
    lines: [{ description: "Workshop", quantity: 1000, unit: "Std." as const, unitPrice: 9500, taxRate: 1900 as const }],
  });
  const festschreiben = async (contactId: string) => revisionen.finalizeQuote(actor, (await angebote.createQuoteDraft(actor, entwurf(contactId))).id);
  const stand = async (id: string) => (await angebote.getQuote(id))!.quote.buyer?.kundenart;

  it("ist ohne Angabe ungeklärt, auch mit Rechtsform im Namen und USt-IdNr.; ohne Angabe bleibt sie, jeder Stand steht als Version da", async () => {
    const neu = await anlegen("Rheinpixel GmbH", { ustId: "DE123456788" });
    expect(neu).toMatchObject({ kundenart: "ungeklaert" });
    expect(await aendern(neu.id, "Rheinpixel GmbH", { kundenart: "gmbh" })).toMatchObject({ kundenart: "gmbh" });
    expect(await aendern(neu.id, "Rheinpixel GmbH", { ort: "Reutlingen" })).toMatchObject({ kundenart: "gmbh" });
    expect(await aendern(neu.id, "Rheinpixel GmbH", { kundenart: "ungeklaert" })).toMatchObject({ kundenart: "ungeklaert" });
    const versionen = await sql`select data ->> 'kundenart' as kundenart from contact_versions where contact_id = ${neu.id} order by version`;
    expect(versionen.map((v) => v.kundenart)).toEqual(["ungeklaert", "gmbh", "gmbh", "ungeklaert"]);
    expect(() => kontakte.contactSchema.parse({ ...kunde("X"), kundenart: "geschaeftlich" })).toThrow();
  });

  it("schreibt mit dem Angebot die Kundenart des Empfängers fest; eine spätere Änderung am Kontakt ändert das Angebot nicht", async () => {
    const { id } = await anlegen("Mara Muster", { kundenart: "privatperson" });
    const angebot = await festschreiben(id);
    expect(await stand(angebot.id)).toBe("privatperson");
    await aendern(id, "Mara Muster", { kundenart: "einzelunternehmen" });
    expect(await stand(angebot.id)).toBe("privatperson");
    // Eine Revision ist eine neue Fassung und nimmt den Stand beim Festschreiben
    const revision = await revisionen.finalizeQuote(actor, (await revisionen.copyQuote(actor, angebot.id, "2026-10-03", true)).id);
    expect(await stand(revision.id)).toBe("einzelunternehmen");
    expect(await stand(angebot.id)).toBe("privatperson");
  });

  it("hält auch „Ungeklärt“ fest und nimmt nach einem Wechsel des Empfängers dessen Kundenart", async () => {
    const offen = await anlegen("Nordwerk Software GmbH");
    const verein = await anlegen("Sportfreunde Beispielstadt", { kundenart: "verein" });
    expect(await stand((await festschreiben(offen.id)).id)).toBe("ungeklaert");
    const draft = await angebote.createQuoteDraft(actor, entwurf(offen.id));
    await angebote.updateQuoteDraft(actor, draft.id, entwurf(verein.id));
    expect(await stand((await revisionen.finalizeQuote(actor, draft.id)).id)).toBe("verein");
  });

  it("steht nur im Angebot, nicht im Käuferstand der Rechnung daraus", async () => {
    const { id } = await anlegen("Sportfreunde Beispielstadt", { kundenart: "verein" });
    const angebot = await festschreiben(id);
    const rechnung = await revisionen.quoteToInvoice(actor, angebot.id, "2026-10-05");
    await angebote.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const [gespeichert] = await sql`select buyer from invoices where id = ${rechnung.id}`;
    expect(gespeichert!.buyer).toMatchObject({ name: "Sportfreunde Beispielstadt" });
    expect(gespeichert!.buyer).not.toHaveProperty("kundenart");
  });

  it("steht auch nicht im Käuferstand der Auftragsbestätigung und des Lieferscheins zum Angebot", async () => {
    const briefe = await import("./order-documents.ts");
    const { db } = await import("../../db/index.ts");
    const { loadCompany } = await import("../stammdaten/index.ts");
    const { id } = await anlegen("Sportfreunde Beispielstadt", { kundenart: "verein" });
    const angebot = await festschreiben(id);
    await angebote.setQuoteDecision(actor, angebot.id, "angenommen");
    const angenommen = await briefe.acceptedQuote(angebot.id);
    const { buyer, seller, contactId } = angenommen.quote;
    const bestaetigung = await briefe.confirmationQuoteDocument(db, angenommen, await loadCompany());
    const vorlage = { seller, contactId, deliveryDate: "2026-10-06", date: "2026-10-06", serviceFrom: null, lines: [] };
    const lieferscheine = [contactId, null].map((kontakt) =>
      briefe.deliveryNoteContent(db, null, { ...vorlage, buyer, contactId: kontakt } as unknown as Parameters<typeof briefe.deliveryNoteContent>[2], ""),
    );
    for (const brief of [bestaetigung, ...(await Promise.all(lieferscheine))]) {
      expect(brief.buyer).toMatchObject({ name: "Sportfreunde Beispielstadt" });
      expect(brief.buyer).not.toHaveProperty("kundenart");
    }
  });
});
