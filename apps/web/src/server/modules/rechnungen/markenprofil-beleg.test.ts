import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Markenprofile an Belegen (#245): Der Entwurf nennt sein Profil in letterhead_profile_id, Vorgabe ist das Profil des
 * Kunden. Beim Festschreiben hält der Verkäufer das Profil fest (seller.profil) samt Marke, Website, E-Mail und Telefon;
 * die Spalte ist danach leer. Folgebelege, Mahnungen und Serienrechnungen richten sich danach. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Markenprofile an Rechnung, Angebot, Mahnung und Serienrechnung (Postgres, #245)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let document: typeof import("./invoice-document.ts");
  let dunning: typeof import("./dunning.ts");
  let recurring: typeof import("./recurring.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let db: typeof import("../../db/index.ts").db;
  const actor = "test-user";
  const STANDARD = "DE89370400440532013000";
  const NORD = "DE02120300000000202051";
  let contactId: string;
  let studio: string;
  let nordId: string;

  const kunde = {
    kundennummer: "",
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
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    document = await import("./invoice-document.ts");
    dunning = await import("./dunning.ts");
    recurring = await import("./recurring.ts");
    stammdaten = await import("../stammdaten/index.ts");
    db = (await import("../../db/index.ts")).db;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate quote_lines, quotes, invoice_lines, invoices, recurring_invoices, invoice_number_counters, quote_number_counters,
      contact_versions, contacts, letterhead_profiles, bankverbindungen, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', ${STANDARD}, 'COBADEFFXXX', 'Commerzbank', 'ist', 'SKR03')`;
    nordId = (
      await stammdaten.createBankverbindung(actor, {
        bezeichnung: "Studio",
        iban: NORD,
        bic: "BYLADEM1001",
        bank: "Deutsche Kreditbank",
        kontoinhaber: "Testfirma Studio",
      })
    ).id;
    studio = await stammdaten.markenprofilAnlegen(actor, {
      name: "Studio",
      brand: "Muster Studio",
      email: "hallo@studio.example",
      phone: "+49 40 555 01",
      website: "studio.example",
      bankverbindungId: nordId,
    });
    contactId = (await stammdaten.createContact(actor, { ...kunde, letterheadProfileId: studio })).id;
  });

  const draftInput = (overrides: Record<string, unknown> = {}) => ({
    contactId,
    issueDate: "2026-09-05",
    serviceFrom: null,
    serviceTo: null,
    paymentTermDays: 14,
    format: "zugferd" as const,
    note: "",
    lines: [{ description: "Gestaltung September", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }],
    ...overrides,
  });

  const festschreiben = async (overrides: Record<string, unknown> = {}) =>
    invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, draftInput(overrides))).id, kleinunternehmerStand);

  it("Vorgabe am Kontakt; festgeschrieben stehen Profil, Marke, Website, E-Mail und Telefon im Verkäufer und in der XML", async () => {
    const draft = await invoices.createDraft(actor, draftInput());
    expect(draft.letterheadProfileId).toBe(studio);
    const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    expect(final.letterheadProfileId).toBeNull();
    expect(final.seller).toMatchObject({
      name: "Testfirma",
      email: "hallo@studio.example",
      telefon: "+49 40 555 01",
      marke: "Muster Studio",
      website: "studio.example",
      profil: { id: studio, name: "Studio" },
      iban: NORD,
    });
    // E-Mail des Verkäufers (BT-34, BT-43) und Telefon (BT-42) aus dem Profil, Name und Steuerdaten aus der Firma
    expect(final.xml).toContain("hallo@studio.example");
    expect(final.xml).toContain("+49 40 555 01");
    expect(final.xml).not.toContain("rechnung@example.com");
    expect(final.xml).toContain("DE123456789");
  });

  it("Standardprofil ohne eigene Angaben: Kontaktangaben und Konto aus den Firmendaten, ohne Marke und Website", async () => {
    const final = await festschreiben({ letterheadProfileId: null });
    expect(final.seller).toMatchObject({ email: "rechnung@example.com", telefon: "+49 941 1", iban: STANDARD });
    expect(final.seller?.profil).toMatchObject({ name: "Standard" });
    expect(final.seller?.marke).toBeUndefined();
    expect(final.seller?.website).toBeUndefined();
  });

  it("Zahlungskonto: das am Beleg vor dem des Profils vor dem der Firma; bei Lastschrift der Standard", async () => {
    const company = await stammdaten.loadCompany();
    const sued = await stammdaten.createBankverbindung(actor, {
      bezeichnung: "Objekt Süd",
      iban: "DE75512108001245126199",
      bic: "",
      bank: "",
      kontoinhaber: "",
    });
    const seller = (optionen: Parameters<typeof document.draftSeller>[2]) => document.draftSeller(db, company, optionen);
    expect((await seller({ bankverbindungId: null, letterheadProfileId: studio })).iban).toBe(NORD);
    expect((await seller({ bankverbindungId: sued.id, letterheadProfileId: studio })).iban).toBe("DE75512108001245126199");
    expect((await seller({ bankverbindungId: null, letterheadProfileId: null })).iban).toBe(STANDARD);
    expect((await seller({ bankverbindungId: null, letterheadProfileId: studio, paymentMethod: "lastschrift" })).iban).toBe(STANDARD);
  });

  it("Wahl im Entwurf: null ist das Standardprofil, ohne Angabe bleibt die bisherige, ein anderer Kunde bringt seins mit", async () => {
    const draft = await invoices.createDraft(actor, draftInput({ letterheadProfileId: null }));
    expect(draft.letterheadProfileId).toBeNull();
    expect((await invoices.updateDraft(actor, draft.id, draftInput())).letterheadProfileId).toBeNull();
    expect((await invoices.updateDraft(actor, draft.id, draftInput({ letterheadProfileId: studio }))).letterheadProfileId).toBe(studio);
    const zweiter = await stammdaten.createContact(actor, { ...kunde, name: "Südwerk GmbH" });
    expect((await invoices.updateDraft(actor, draft.id, draftInput({ contactId: zweiter.id }))).letterheadProfileId).toBeNull();
    await expect(invoices.createDraft(actor, draftInput({ letterheadProfileId: crypto.randomUUID() }))).rejects.toThrow(/gibt es nicht mehr/);
  });

  it("Storno, Kopie und Rechnung aus dem Angebot übernehmen das Profil; ist es gelöscht, gilt das des Kunden", async () => {
    const final = await festschreiben();
    expect((await invoices.cancelInvoice(actor, final.id, "2026-09-06")).seller?.profil?.id).toBe(studio);
    expect((await invoices.copyInvoice(actor, (await festschreiben()).id, "2026-09-10")).letterheadProfileId).toBe(studio);

    const quote = await invoices.createQuoteDraft(actor, {
      contactId,
      letterheadProfileId: studio,
      issueDate: "2026-09-05",
      validUntil: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    const angebot = await quotes.finalizeQuote(actor, quote.id);
    expect(angebot.letterheadProfileId).toBeNull();
    expect(angebot.seller).toMatchObject({ profil: { id: studio }, email: "hallo@studio.example" });
    expect((await quotes.quoteToInvoice(actor, quote.id, "2026-09-10")).letterheadProfileId).toBe(studio);

    const spaeter = await festschreiben();
    const entwurf = await invoices.createDraft(actor, draftInput());
    await stammdaten.markenprofilLoeschen(actor, studio);
    // Festgeschrieben bleibt die Kopie; Entwurf und Kontakt nehmen das Standardprofil
    expect((await invoices.getInvoice(spaeter.id))?.invoice.seller?.profil?.id).toBe(studio);
    expect((await invoices.getInvoice(entwurf.id))?.invoice.letterheadProfileId).toBeNull();
    expect((await invoices.copyInvoice(actor, spaeter.id, "2026-09-12")).letterheadProfileId).toBeNull();
  });

  it("Mahnung in der Gestaltung des Profils der Rechnung; ist es gelöscht, in der des Standardprofils", async () => {
    const final = await festschreiben();
    expect((await dunning.dunningDraft(final.id, "2026-10-15"))?.profil).toBe(studio);
    await stammdaten.markenprofilLoeschen(actor, studio);
    const [standard] = await sql`select id from letterhead_profiles where is_default`;
    expect((await dunning.dunningDraft(final.id, "2026-10-15"))?.profil).toBe(standard!.id);
  });

  it("Serienrechnung: ohne Wahl das Profil des Kunden bei jedem Lauf, sonst das gewählte", async () => {
    const vorlage = (letterheadProfileId: string | null) => ({
      name: "Wartung Nordwerk",
      active: true,
      contactId,
      format: "zugferd" as const,
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer" as const,
      exemptionReason: "",
      lines: [{ description: "Wartung {monat}", quantity: 1000, unit: "Psch." as const, unitPrice: 50_000, taxRate: 1900 as const }],
      recurrence: "P1M",
      nextDate: "2026-09-30",
      endDate: "2026-09-30",
      servicePeriod: "laufend" as const,
      mode: "entwurf" as const,
      letterheadProfileId,
    });
    const zweites = await stammdaten.markenprofilAnlegen(actor, {
      name: "Beratung",
      brand: "",
      email: "",
      phone: "",
      website: "",
      bankverbindungId: null,
    });
    await recurring.createRecurring(actor, vorlage(null));
    await recurring.createRecurring(actor, vorlage(zweites));
    await expect(recurring.createRecurring(actor, vorlage(crypto.randomUUID()))).rejects.toThrow(/gibt es nicht mehr/);
    expect((await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).created).toBe(2);
    const rows = await sql`select letterhead_profile_id from invoices order by letterhead_profile_id = ${studio}`;
    expect(rows.map((r) => r.letterhead_profile_id).sort()).toEqual([studio, zweites].sort());
  });

  // Angriffstests sicherheit-pruefen (#245)
  it("Angriff: Profil löschen oder einer festgeschriebenen Rechnung unterschieben bricht kein Siegel und ändert sie nicht", async () => {
    const final = await festschreiben();
    const quote = await invoices.createQuoteDraft(actor, {
      contactId,
      letterheadProfileId: studio,
      issueDate: "2026-09-05",
      validUntil: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    await quotes.finalizeQuote(actor, quote.id);
    const vorher = await sql`select seller, locked_at from invoices where id = ${final.id}`;
    // Die Prüfung meldet auch Reste aus dem Leeren vor dem Test (Audit-Log bleibt); gezählt wird, was das Löschen dazubringt
    const befunde = () => sql`select art, tabelle, zeile, befund from haben_integrity_problems() order by 1, 2, 3, 4`;
    const befundeVorher = await befunde();

    await stammdaten.markenprofilLoeschen(actor, studio);
    const zweites = await stammdaten.markenprofilAnlegen(actor, { name: "Fremd", brand: "", email: "", phone: "", website: "", bankverbindungId: null });
    // Direkt in der Datenbank: Ein Profil an einer festgeschriebenen Rechnung oder einem Angebot lehnt sie ab
    await expect(sql`update invoices set letterhead_profile_id = ${zweites} where id = ${final.id}`).rejects.toThrow();
    await expect(sql`update quotes set letterhead_profile_id = ${zweites} where id = ${quote.id}`).rejects.toThrow();

    expect(await sql`select seller, locked_at from invoices where id = ${final.id}`).toEqual(vorher);
    expect(await befunde()).toEqual(befundeVorher);
    expect((await befunde()).filter((b) => b.zeile === final.id || b.zeile === quote.id)).toEqual([]);
  });

  it("Angriff: ein unbekanntes Profil am Entwurf über Rechnung und Angebot wird abgelehnt, nicht still übernommen", async () => {
    await expect(invoices.createDraft(actor, draftInput({ letterheadProfileId: crypto.randomUUID() }))).rejects.toThrow(/gibt es nicht mehr/);
  });
});
