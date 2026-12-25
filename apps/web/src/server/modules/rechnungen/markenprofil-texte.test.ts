import { DUNNING_TEXTS, dunningTexts } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Einleitung, Schluss und Belegtexte je Markenprofil (#245): Der Standard-Textbaustein und der Satz unter der Summe kommen
 * aus dem Profil des Belegs, sonst gilt der für alle Marken bzw. der aus den Firmendaten. Den Satz auf dem Blatt prüft
 * satz-unter-summe.test.ts. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Texte je Markenprofil (Postgres, #245)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let dunning: typeof import("./dunning.ts");
  let texte: typeof import("./mahnung-texte.ts");
  let docs: typeof import("./order-documents.ts");
  let platzhalter: typeof import("./beleg-markenprofil.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let db: typeof import("../../db/index.ts").db;
  const actor = "test-user";
  let contactId: string;
  let studio: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    dunning = await import("./dunning.ts");
    texte = await import("./mahnung-texte.ts");
    docs = await import("./order-documents.ts");
    platzhalter = await import("./beleg-markenprofil.ts");
    stammdaten = await import("../stammdaten/index.ts");
    db = (await import("../../db/index.ts")).db;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate dunnings, text_blocks, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, letterhead_profiles, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    studio = await stammdaten.markenprofilAnlegen(actor, { name: "Studio", brand: "Muster Studio", email: "", phone: "", website: "", bankverbindungId: null });
    contactId = (
      await stammdaten.createContact(actor, {
        kundennummer: "",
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
        letterheadProfileId: studio,
      })
    ).id;
  });

  type Standard = NonNullable<import("../stammdaten/index.ts").TextBlockInput["standardFuer"]>;
  const baustein = (kind: "kopf" | "fuss", text: string, standardFuer: Standard | null, letterheadProfileId: string | null = null) =>
    stammdaten.createTextBlock(actor, { name: text, kind, text, contactId: null, standardFuer, letterheadProfileId });
  const standards = async () =>
    (await sql`select name, standard_fuer, letterhead_profile_id from text_blocks where standard_fuer is not null order by name`).map((r) => r.name);
  const lines = [{ description: "Gestaltung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }];

  it("der Standard des Profils geht dem für alle vor, Kopf- und Fußtext einzeln; das Standardprofil sieht nur die für alle", async () => {
    await baustein("kopf", "Für alle", "rechnung");
    await baustein("fuss", "Danke", "rechnung");
    await baustein("kopf", "Vom Studio", "rechnung", studio);
    expect(await stammdaten.standardTexte("rechnung", studio)).toEqual({ kopf: "Vom Studio", fuss: "Danke" });
    expect(await stammdaten.standardTexte("rechnung", null)).toEqual({ kopf: "Für alle", fuss: "Danke" });
    expect(await stammdaten.standardTexte("angebot", studio)).toEqual({ kopf: "", fuss: "" });
    expect(await invoices.newDraftDefaults("2026-09-05", studio)).toMatchObject({ intro: "Vom Studio", note: "Danke" });
    // Ein unbekanntes Profil, etwa an einem älteren Beleg, nimmt wie die Gestaltung das Standardprofil
    expect(await stammdaten.standardTexte("rechnung", crypto.randomUUID())).toEqual({ kopf: "Für alle", fuss: "Danke" });
  });

  it("je Profil höchstens ein Standard: Ein neuer löst nur den desselben Profils ab, Archivieren löst ihn ganz", async () => {
    await baustein("kopf", "Für alle", "rechnung");
    const erster = await baustein("kopf", "Studio alt", "rechnung", studio);
    const neuer = await baustein("kopf", "Studio neu", "rechnung", studio);
    expect(await standards()).toEqual(["Für alle", "Studio neu"]);
    await stammdaten.setTextBlockArchived(actor, neuer.id, true);
    expect(await standards()).toEqual(["Für alle"]);
    const rows = await sql`select letterhead_profile_id from text_blocks where id in ${sql([erster.id, neuer.id])}`;
    expect(rows.map((r) => r.letterhead_profile_id)).toEqual([null, null]);
  });

  it("ein Profil ohne Standard und ein unbekanntes Profil werden abgelehnt", async () => {
    await expect(baustein("kopf", "Ohne Standard", null, studio)).rejects.toThrow(/passt nur zu einem Standard/);
    await expect(baustein("kopf", "Fremd", "rechnung", crypto.randomUUID())).rejects.toThrow(/gibt es nicht mehr/);
  });

  it("Profil löschen: seine Bausteine bleiben, sind aber kein Standard mehr", async () => {
    await baustein("kopf", "Für alle", "rechnung");
    await baustein("kopf", "Vom Studio", "rechnung", studio);
    await stammdaten.markenprofilLoeschen(actor, studio);
    expect(await standards()).toEqual(["Für alle"]);
    expect((await stammdaten.listTextBlocks()).map((b) => b.name).sort()).toEqual(["Für alle", "Vom Studio"]);
  });

  it("Mahnung mit den Texten der Marke der Rechnung", async () => {
    await baustein("kopf", "Erinnerung vom Studio", "mahnstufe_1", studio);
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-09-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
    });
    const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    expect((await dunning.dunningDraft(final.id, "2026-10-15"))?.texts[1]).toEqual({ intro: "Erinnerung vom Studio", closing: DUNNING_TEXTS[1].closing });
    expect((await texte.mahnTexte(null))[1]).toEqual({ intro: DUNNING_TEXTS[1].intro, closing: DUNNING_TEXTS[1].closing });
    // Erhaltene Gutschrift (#3744): Der Text der Marke bleibt, die Vorgaben daneben nennen die Gutschrift
    expect((await texte.mahnTexte(studio, "gutschrift"))[1].intro).toBe("Erinnerung vom Studio");
    const ohneMarke = await texte.mahnTexte(null, "gutschrift");
    expect(ohneMarke).toEqual(dunningTexts("gutschrift"));
    expect(ohneMarke[1].intro).toContain("Gutschrift");
  });

  it("Auftragsbestätigung zum Angebot der Marke: ihr Standardtext", async () => {
    await baustein("kopf", "Bestätigung für alle", "auftragsbestaetigung");
    await baustein("kopf", "Bestätigung vom Studio", "auftragsbestaetigung", studio);
    const einleitung = async (letterheadProfileId: string | null) => {
      const draft = await invoices.createQuoteDraft(actor, {
        contactId,
        letterheadProfileId,
        issueDate: "2026-09-05",
        validUntil: "2026-10-05",
        serviceFrom: null,
        serviceTo: null,
        note: "",
        lines,
      });
      await quotes.finalizeQuote(actor, draft.id);
      await invoices.setQuoteDecision(actor, draft.id, "angenommen");
      const accepted = await docs.acceptedQuote(draft.id);
      return (await docs.confirmationQuoteDocument(db, accepted, await stammdaten.loadCompany())).intro;
    };
    expect(await einleitung(studio)).toBe("Bestätigung vom Studio");
    expect(await einleitung(null)).toBe("Bestätigung für alle");
  });

  it("Belegtexte: je Text und Sprache der des Profils, sonst der aus den Firmendaten; zurücksetzen gilt nur dem Profil", async () => {
    const ueberweisung = "rechnung.zahlung.ueberweisung" as const;
    await stammdaten.saveBelegtext(actor, { slug: ueberweisung, sprache: "de", text: "Bitte bis {faellig} zahlen." });
    await stammdaten.saveBelegtext(actor, { slug: ueberweisung, sprache: "en", text: "Please pay by {faellig}." });
    await stammdaten.saveBelegtext(actor, { slug: ueberweisung, sprache: "de", text: "Überweise dem Studio bis {faellig}." }, studio);
    const texte = async (letterheadProfileId: string | null) =>
      (await platzhalter.belegSaetze(db, await stammdaten.loadCompany(), { letterheadProfileId })).belegtexte;
    const firma = { de: "Bitte bis {faellig} zahlen.", en: "Please pay by {faellig}." };
    expect(await texte(studio)).toEqual({ [ueberweisung]: { ...firma, de: "Überweise dem Studio bis {faellig}." } });
    expect(await texte(null)).toEqual({ [ueberweisung]: firma });

    await stammdaten.resetBelegtext(actor, ueberweisung, "de", studio);
    expect(await texte(studio)).toEqual({ [ueberweisung]: firma });
    await expect(stammdaten.saveBelegtext(actor, { slug: ueberweisung, sprache: "de", text: "x {faellig}" }, crypto.randomUUID())).rejects.toThrow(
      /gibt es nicht mehr/,
    );
  });
});
