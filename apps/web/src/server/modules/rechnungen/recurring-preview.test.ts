import { asDraft, type InvoiceDocument, pdfData, type SheetData, sheetText, texts } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Dokument des zuletzt gesetzten Entwurfs-PDFs: So sieht die Rechnung aus, die der Lauf wirklich angelegt hat */
const entwurf = vi.hoisted(() => ({ doc: null as unknown }));
vi.mock("@haben/dokumente", async (original) => {
  const echt = await original<typeof import("@haben/dokumente")>();
  return {
    ...echt,
    renderInvoiceDraftPdf: (doc: Parameters<typeof echt.renderInvoiceDraftPdf>[0]) => {
      entwurf.doc = doc;
      return { pdf: new Uint8Array(), filename: "Entwurf.pdf" };
    },
  };
});

/*
 * Vorschau der nächsten Rechnung in der Vorlage (#3829): dasselbe Blatt wie im Rechnungseditor, aus dem ungespeicherten
 * Formular. Maßstab ist der Entwurf, den der Lauf zum selben Termin anlegt. Die Vorschau selbst schreibt nichts. Gebucht
 * wird nichts, SKR03/SKR04 und Ist/Soll spielen keine Rolle. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Vorschau der nächsten Rechnung einer Vorlage (Postgres, #3829)", () => {
  let sql: postgres.Sql;
  let recurring: typeof import("./recurring.ts");
  let preview: typeof import("./recurring-preview.ts");
  let draftPdf: typeof import("./draft-pdf.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "test-user";
  const TERMIN = "2026-09-30";
  let contactId: string;
  let mara: string;

  const kunde = {
    kundennummer: "K-7",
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
    sql = await setupTestDb({ echtePdf: true });
    recurring = await import("./recurring.ts");
    preview = await import("./recurring-preview.ts");
    draftPdf = await import("./draft-pdf.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices, recurring_invoices, invoice_number_counters,
      sepa_mandate_files, sepa_mandate_revocations, sepa_mandates, contact_persons, contact_versions, contacts, letterhead_profiles,
      bankverbindungen, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, glaeubiger_id)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'DE98ZZZ09999999999')`;
    contactId = (await stammdaten.createContact(actor, kunde)).id;
    mara = await stammdaten.createContactPerson(actor, contactId, {
      ...{ name: "Mara Beispiel", email: "mara@nordwerk.example", telefon: "", funktion: "Einkauf" },
      anrede: "Sehr geehrte Frau Beispiel",
    });
  });

  const wartung = { description: "Wartung {monat} {jahr}", quantity: 1000, unit: "Psch." as const, unitPrice: 50_000, taxRate: 1900 as const };

  const vorlage = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}): import("./recurring.ts").RecurringInput => ({
    name: "Wartung Nordwerk",
    active: true,
    contactId,
    contactPersonId: mara,
    format: "zugferd" as const,
    paymentTermDays: 14,
    intro: "{anrede}, Abrechnung {zeitraum}.",
    note: "Fällig am {faellig}",
    taxTreatment: "regulaer" as const,
    exemptionReason: "",
    priceMode: "netto" as const,
    paymentMethod: "ueberweisung" as const,
    lines: [{ ...wartung, detail: "Quartal {quartal}", heading: "Objekt {monat}", textAfter: "Turnus {jahr}" }],
    recurrence: "P1M",
    nextDate: TERMIN,
    endDate: null,
    servicePeriod: "laufend" as const,
    mode: "entwurf" as const,
    ...overrides,
  });

  /** Aus demselben Formular, wie es die Seite schickt: ohne Name, Ablauf und Versand */
  const eingabe = (form: object = vorlage()) => ({ anchorDay: 30, ...form });
  const vorschau = async (form?: object, today = TERMIN) => preview.recurringPreview(preview.recurringPreviewSchema.parse(eingabe(form)), today);
  const zeilen = (blatt: { text: { lines: string[] }[] }) =>
    blatt.text
      .flatMap((teil) => teil.lines)
      .join("\n")
      .replace(/[^\S\n]+/g, " ");

  /** Legt die Vorlage an, lässt den Lauf den Termin anlegen und gibt den Text des Entwurfs zurück */
  const textDesLaufs = async (form: import("./recurring.ts").RecurringInput) => {
    const { id } = await recurring.createRecurring(actor, form);
    expect(await recurring.runDueRecurring(TERMIN, kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    const [rechnung] = await sql<{ id: string }[]>`select id from invoices where recurring_id = ${id}`;
    await draftPdf.invoiceDraftPdf(rechnung!.id);
    const doc = entwurf.doc as Omit<InvoiceDocument, "number">;
    const t = texts(doc.language, doc.currency);
    return sheetText(asDraft(pdfData({ ...doc, number: t.draft.mark }), t) as unknown as SheetData);
  };

  const mandat = (id = contactId, patch: { reference?: string; signedOn?: string } = {}, today = "2026-08-02") =>
    stammdaten.createMandate(
      actor,
      id,
      {
        ...{ reference: "KD-7-01", signedOn: "2026-08-01", scheme: "CORE", firstSequence: "FRST" },
        ...{ debtorName: "Nordwerk Software GmbH", debtorIban: "DE02120300000000202051" },
        ...patch,
      },
      today,
    );

  it("zeigt den nächsten Termin mit ersetzten Platzhaltern, Ansprechpartner und „ENTWURF“ statt einer Nummer", async () => {
    const blatt = await vorschau();
    expect(blatt.svg.startsWith("<svg")).toBe(true);
    const text = zeilen(blatt);
    expect(text).toContain("Mara Beispiel");
    expect(text).toContain("Sehr geehrte Frau Beispiel, Abrechnung September 2026.");
    expect(text).toContain("Objekt September");
    expect(text).toContain("Wartung September 2026");
    expect(text).toContain("Quartal Q3");
    expect(text).toContain("Turnus 2026");
    expect(text).toContain("Fällig am 14.10.2026");
    expect(text).toContain("595,00");
    expect(text).toContain("ENTWURF");
    expect(text).not.toMatch(/\{\w+\}/);
  });

  it("legt nichts an, verbraucht keine Nummer und lässt die Vorlage, wie sie ist", async () => {
    const { id } = await recurring.createRecurring(actor, vorlage());
    const stand = async () => ({
      vorlage: await sql`select * from recurring_invoices where id = ${id}`,
      rechnungen: await sql`select id from invoices`,
      nummern: await sql`select * from invoice_number_counters`,
      protokoll: await sql`select count(*) from audit_log`,
    });
    const vorher = await stand();
    await vorschau(vorlage({ paymentTermDays: 30, intro: "Nur zur Ansicht" }));
    expect(await stand()).toEqual(vorher);
  });

  it("zeigt dasselbe wie der Entwurf, den der Lauf anlegt: Skonto, Markenprofil und Zahlungskonto vom Kunden", async () => {
    const konto = async (bezeichnung: string, iban: string) =>
      (await stammdaten.createBankverbindung(actor, { bezeichnung, iban, bic: "", bank: "", kontoinhaber: "" })).id;
    const profil = { brand: "Muster Studio", email: "hallo@studio.example", phone: "", website: "studio.example" };
    const studio = await stammdaten.markenprofilAnlegen(actor, { ...profil, name: "Studio", bankverbindungId: null });
    contactId = (
      await stammdaten.createContact(actor, {
        ...{ ...kunde, kundennummer: "K-8", name: "Rheinpixel GmbH" },
        ...{ letterheadProfileId: studio, bankverbindungId: await konto("Studio", "DE02120300000000202051") },
        ...{ skonto: [{ days: 7, percent: 200 }] },
      })
    ).id;
    const form = vorlage({ contactPersonId: null });
    const blatt = await vorschau(form);
    expect(blatt.text).toEqual(await textDesLaufs(form));
    const text = zeilen(blatt);
    expect(text).toContain("hallo@studio.example");
    expect(text).toContain("DE02 1203 0000 0000 2020 51");
    expect(text).toContain("07.10.2026");
  });

  it("zeigt dasselbe wie der Entwurf bei Lastschrift, Bruttopreisen, englischem Kunden und gegliederten Nummern", async () => {
    contactId = (
      await stammdaten.createContact(actor, { ...kunde, kundennummer: "K-9", name: "Harbour Ltd", language: "en", skonto: [{ days: 7, percent: 200 }] })
    ).id;
    await mandat(contactId);
    const form = vorlage({
      ...{ contactPersonId: null, paymentMethod: "lastschrift" as const, priceMode: "brutto" as const, groupedNumbering: true, propertyRetention: true },
      lines: [
        { ...wartung, itemNumber: "W-1", arbeitskosten: true, subtotalAfter: true },
        { ...wartung, description: "Hosting", hidePrice: true },
      ],
    });
    const blatt = await vorschau(form);
    expect(blatt.text).toEqual(await textDesLaufs(form));
    const text = zeilen(blatt);
    expect(text).toContain("KD-7-01");
    expect(text).toContain("DRAFT");
  });

  const ohneSteuer = [{ ...wartung, taxRate: 0 as const }];
  const heilbehandlung = { exemption: { number: "14", letter: "a" }, ancillary: null, foreignPlace: null, assetDisposal: false } as const;
  it.each([
    ["steuerfrei", { taxTreatment: "steuerfrei", taxDetails: heilbehandlung, lines: ohneSteuer }, "§ 4 Nr. 14 Buchst. a UStG"],
    ["mit Reverse Charge", { taxTreatment: "reverse_charge", lines: ohneSteuer }, "Reverse Charge"],
    ["als Kleinunternehmer", { taxTreatment: "kleinunternehmer", lines: ohneSteuer }, "§ 19"],
    // 06.01.2027 ist nur in einigen Ländern Feiertag, die Firma sitzt in Bayern
    ["mit Fälligkeit am Feiertag des Bundeslands", { paymentTermDays: 98 }, "07.01.2027"],
    ["im Wochenabstand", { recurrence: "P2W", servicePeriod: "vorher" }, "16.09.2026"],
    ["ab Rechnungsdatum", { recurrence: "P1Y", servicePeriod: "ab" }, "29.09.2027"],
    ["bis zum Vortag", { recurrence: "P1Y", servicePeriod: "vortag" }, "30.09.2025"],
  ] as const)("zeigt %s dasselbe wie der Entwurf des Laufs", async (_fall, patch, erwartet) => {
    const form = vorlage(patch as Partial<import("./recurring.ts").RecurringInput>);
    const blatt = await vorschau(form);
    expect(blatt.text).toEqual(await textDesLaufs(form));
    expect(zeilen(blatt)).toContain(erwartet);
  });

  it("richtet den Zeitraum ab Rechnungsdatum nach dem Ankertag der Vorlage (#4581)", async () => {
    const form = { ...vorlage({ servicePeriod: "ab", nextDate: "2027-02-28" }), anchorDay: 31 };
    expect(zeilen(await vorschau(form))).toContain("28.02.2027 – 30.03.2027");
  });

  it("richtet den Zeitraum bis zum Vortag nach dem Ankertag der Vorlage (#4633)", async () => {
    const form = { ...vorlage({ servicePeriod: "vortag", nextDate: "2027-02-28" }), anchorDay: 31 };
    expect(zeilen(await vorschau(form))).toContain("31.01.2027 – 27.02.2027");
  });

  it("nimmt das gewählte Markenprofil vor dem des Kunden", async () => {
    const anlegen = (name: string) =>
      stammdaten.markenprofilAnlegen(actor, { name, brand: name, email: `${name}@marke.example`, phone: "", website: "", bankverbindungId: null });
    const [eins, zwei] = [await anlegen("eins"), await anlegen("zwei")];
    contactId = (await stammdaten.createContact(actor, { ...kunde, kundennummer: "K-8", letterheadProfileId: eins })).id;
    expect(zeilen(await vorschau(vorlage({ contactPersonId: null })))).toContain("eins@marke.example");
    expect(zeilen(await vorschau(vorlage({ contactPersonId: null, letterheadProfileId: zwei })))).toContain("zwei@marke.example");
  });

  it("lässt eine inzwischen deaktivierte Person weg, wie der Lauf", async () => {
    await stammdaten.setContactPersonActive(actor, mara, false);
    const text = zeilen(await vorschau());
    expect(text).toContain("Nordwerk Software GmbH");
    expect(text).not.toContain("Mara Beispiel");
  });

  it("sagt ohne gültiges Lastschriftmandat dasselbe wie der Lauf, statt eine Überweisung zu zeigen", async () => {
    const form = vorlage({ paymentMethod: "lastschrift" });
    const meldung = "Kein gültiges Lastschriftmandat für Nordwerk Software GmbH am 14.10.2026";
    await expect(vorschau(form)).rejects.toThrow(meldung);
    await recurring.createRecurring(actor, form);
    expect((await recurring.runDueRecurring(TERMIN, kleinunternehmerStand)).errors).toEqual([`Wartung Nordwerk: ${meldung}`]);
  });

  it("speichert bei Lastschrift kein Skonto, auch wenn der Kunde eines hat", async () => {
    contactId = (
      await stammdaten.createContact(actor, { ...kunde, kundennummer: "K-9", name: "Harbour Ltd", language: "en", skonto: [{ days: 7, percent: 200 }] })
    ).id;
    await mandat(contactId);
    // Gegenstück: Per Überweisung steht das Skonto da
    expect(zeilen(await vorschau(vorlage({ contactPersonId: null })))).toContain("2% cash discount");
    const einzug = vorlage({ contactPersonId: null, paymentMethod: "lastschrift" });
    expect(zeilen(await vorschau(einzug))).not.toContain("cash discount");
    const { id } = await recurring.createRecurring(actor, einzug);
    await recurring.runDueRecurring(TERMIN, kleinunternehmerStand);
    const rechnungen = await sql`select payment_method, skonto from invoices where recurring_id = ${id}`;
    expect([...rechnungen]).toEqual([{ payment_method: "lastschrift", skonto: [] }]);
  });

  it("nimmt bei nachgeholten Terminen je das Mandat, das an der Fälligkeit gilt", async () => {
    const alt = await mandat();
    await stammdaten.revokeMandate(actor, alt, { revokedOn: "2026-10-20", reason: "" });
    const neu = await mandat(contactId, { reference: "KD-7-02", signedOn: "2026-10-21" }, "2026-10-30");
    const { id } = await recurring.createRecurring(actor, vorlage({ contactPersonId: null, paymentMethod: "lastschrift" }));
    // Fällig am 14.10. (altes Mandat) und am 13.11.2026 (neues Mandat)
    expect(await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).toMatchObject({ created: 2, errors: [] });
    const rechnungen = await sql`select recurring_date::text as termin, sepa_mandate_id as mandat from invoices where recurring_id = ${id} order by 1`;
    expect([...rechnungen]).toEqual([
      { termin: "2026-09-30", mandat: alt },
      { termin: "2026-10-30", mandat: neu },
    ]);
  });

  it("lehnt ein Mandat ab, das vor der Fälligkeit endet, auch wenn es heute noch gilt", async () => {
    await stammdaten.revokeMandate(actor, await mandat(), { revokedOn: "2026-10-10", reason: "" });
    const form = vorlage({ paymentMethod: "lastschrift" });
    const meldung = "Kein gültiges Lastschriftmandat für Nordwerk Software GmbH am 14.10.2026";
    await expect(vorschau(form)).rejects.toThrow(meldung);
    await recurring.createRecurring(actor, form);
    expect(await recurring.runDueRecurring(TERMIN, kleinunternehmerStand)).toMatchObject({ created: 0, errors: [`Wartung Nordwerk: ${meldung}`] });
  });

  it("geht schon, bevor Kunde und Positionen feststehen, auch mit Lastschrift", async () => {
    for (const paymentMethod of ["ueberweisung", "lastschrift"] as const) {
      const text = zeilen(await vorschau({ ...vorlage({ paymentMethod, contactPersonId: null }), contactId: null, lines: [] }));
      expect(text).toContain("[Kunde wählen]");
      expect(text).toContain("Abrechnung September 2026.");
    }
  });

  it("lehnt einen Termin oder Abstand ab, den es nicht gibt", () => {
    expect(preview.recurringPreviewSchema.safeParse(eingabe()).success).toBe(true);
    for (const falsch of [{ nextDate: "" }, { nextDate: "2026-02-30" }, { recurrence: "P0M" }, { paymentTermDays: 121 }]) {
      expect(preview.recurringPreviewSchema.safeParse({ ...eingabe(), ...falsch }).success, JSON.stringify(falsch)).toBe(false);
    }
  });
});
