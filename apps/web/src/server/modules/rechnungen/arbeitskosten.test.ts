import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { pdfText } from "./test-pdf-text.ts";
import { pdfOf } from "../../test-erzeugtes-pdf.ts";

// Anteil der Arbeits-, Maschinen- und Fahrtkosten (§ 35a EStG, #712): Kennzeichen je Position, Satz unter den Summen und im XML
describe.skipIf(!testDatabaseUrl)("Arbeits-, Maschinen- und Fahrtkosten nach § 35a EStG (Postgres, #712)", () => {
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let recurring: typeof import("./recurring.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    recurring = await import("./recurring.ts");
    contacts = await import("../stammdaten/contacts.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate articles, recurring_invoices, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    const contact = await contacts.createContact(actor, {
      kundennummer: "10001",
      name: "Erika Mustermann",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "kunde@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    contactId = contact.id;
  });

  // Beispiel aus #712, mit 19 %: 3 Melder je 31,00 €, Montage 3 × 8,00 €, Anfahrt 35,00 € → Arbeit und Fahrt 59,00 € netto, 70,21 € brutto
  const melder = { description: "Rauchwarnmelder", quantity: 3000, unit: "Stk." as const, unitPrice: 3100, taxRate: 1900 as const };
  const montage = { description: "Montage", quantity: 3000, unit: "Stk." as const, unitPrice: 800, taxRate: 1900 as const, arbeitskosten: true };
  const anfahrt = { description: "Anfahrt", quantity: 1000, unit: "Psch." as const, unitPrice: 3500, taxRate: 1900 as const, arbeitskosten: true };
  const satz = "Darin sind Arbeits-, Maschinen- und Fahrtkosten von 70,21 € inkl. USt enthalten (§ 35a EStG).";
  const entwurf = (lines: object[]) =>
    invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: lines as never,
    });
  /** Betrag und Währung trennt ein geschütztes Leerzeichen (formatEuro) */
  const ohneNbsp = (text: string | null | undefined) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");
  const kennzeichen = async (table: "invoice_lines" | "quote_lines", column: "invoice_id" | "quote_id", id: string) =>
    (await sql`select arbeitskosten from ${sql(table)} where ${sql(column)} = ${id} order by position`).map((r) => r.arbeitskosten);

  it("nennt den Anteil in PDF und XML der festgeschriebenen Rechnung; Storno und Kopie behalten das Kennzeichen", async () => {
    const rechnung = await invoices.finalizeInvoice(actor, (await entwurf([melder, montage, anfahrt])).id, kleinunternehmerStand);
    expect(await kennzeichen("invoice_lines", "invoice_id", rechnung.id)).toEqual([false, true, true]);
    expect(ohneNbsp(rechnung.xml)).toContain(satz);
    const text = pdfText(await pdfOf(rechnung));
    if (text !== null) expect(text).toContain(satz);

    const storno = await invoices.cancelInvoice(actor, rechnung.id, "2026-11-03");
    expect(await kennzeichen("invoice_lines", "invoice_id", storno.id)).toEqual([false, true, true]);
    expect(ohneNbsp(storno.xml)).toMatch(/Arbeits-, Maschinen- und Fahrtkosten von [-−]70,21 €/);

    const kopie = await invoices.copyInvoice(actor, rechnung.id, "2026-12-01");
    expect(await kennzeichen("invoice_lines", "invoice_id", kopie.id)).toEqual([false, true, true]);
  }, 60_000);

  it("ohne Kennzeichen kein Satz; die Rechnung bleibt wie bisher", async () => {
    const rechnung = await invoices.finalizeInvoice(actor, (await entwurf([melder, { ...montage, arbeitskosten: false }])).id, kleinunternehmerStand);
    expect(await kennzeichen("invoice_lines", "invoice_id", rechnung.id)).toEqual([false, false]);
    expect(rechnung.xml).not.toContain("§ 35a");
  }, 60_000);

  it("Angebot: optionale Positionen zählen nicht mit; Kopie und Rechnung aus dem Angebot behalten das Kennzeichen", async () => {
    const angebotsEntwurf = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "",
      note: "",
      lines: [melder, montage, anfahrt, { ...anfahrt, description: "Zweite Anfahrt", kind: "optional" }] as never,
    });
    const angebot = await quotes.finalizeQuote(actor, angebotsEntwurf.id);
    expect(await kennzeichen("quote_lines", "quote_id", angebot.id)).toEqual([false, true, true, true]);
    const pdf = await quotes.loadQuotePdf(angebot.id);
    expect(pdf).not.toBeNull();
    const text = pdfText(pdf!.pdf);
    if (text !== null) expect(text).toContain(satz);

    const kopie = await quotes.copyQuote(actor, angebot.id, "2026-12-01");
    expect(await kennzeichen("quote_lines", "quote_id", kopie.id)).toEqual([false, true, true, true]);
    await invoices.setQuoteDecision(actor, angebot.id, "angenommen");
    const ausAngebot = await quotes.quoteToInvoice(actor, angebot.id, "2026-12-01");
    expect((await kennzeichen("invoice_lines", "invoice_id", ausAngebot.id)).slice(0, 3)).toEqual([false, true, true]);
  }, 60_000);

  it("der Artikel bringt das Kennzeichen als Vorgabe mit; die wiederkehrende Rechnung gibt es an jede Rechnung weiter", async () => {
    const artikel = await stammdaten.createArticle(actor, {
      description: "Wartung Rauchwarnmelder",
      unit: "Stk.",
      unitPrice: 800,
      taxRate: 1900,
      arbeitskosten: true,
    });
    expect(artikel.arbeitskosten).toBe(true);
    expect((await stammdaten.createArticle(actor, { description: "Batterie", unit: "Stk.", unitPrice: 500, taxRate: 1900 })).arbeitskosten).toBe(false);

    await recurring.createRecurring(actor, {
      name: "Wartung Erika Mustermann",
      active: true,
      contactId,
      format: "zugferd",
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer",
      exemptionReason: "",
      lines: [
        { ...melder, quantity: 1000 },
        { ...montage, quantity: 1000 },
      ],
      recurrence: "P1Y" as const,
      nextDate: "2026-11-02",
      endDate: null,
      servicePeriod: "laufend",
      mode: "entwurf",
    });
    expect((await recurring.runDueRecurring("2026-11-02", kleinunternehmerStand)).created).toBe(1);
    const [erzeugt] = await sql`select id from invoices`;
    expect(await kennzeichen("invoice_lines", "invoice_id", erzeugt!.id)).toEqual([false, true]);
  }, 60_000);

  // #3620: 3 Rauchwarnmelder mit Montage je 40,00 €, davon 24,00 € je Stück Arbeit → 72,00 € netto, 85,68 € brutto
  describe("Teil einer Position (#3620)", () => {
    const betrag = { kind: "betrag" as const, value: 2400 };
    const prozent = { kind: "prozent" as const, value: 6000 };
    const teils = { ...montage, description: "Rauchwarnmelder mit Montage", unitPrice: 4000, arbeitsanteil: betrag };
    const teilsSatz = "Darin sind Arbeits-, Maschinen- und Fahrtkosten von 85,68 € inkl. USt enthalten (§ 35a EStG).";
    const anteile = async (table: "invoice_lines" | "quote_lines", column: "invoice_id" | "quote_id", id: string) =>
      (
        await sql`select arbeitsanteil_prozent as prozent, arbeitsanteil_betrag as betrag from ${sql(table)} where ${sql(column)} = ${id} order by position`
      ).map((r) => [r.prozent, r.betrag === null ? null : Number(r.betrag)]);
    const vorlage = (lines: object[]) => ({
      name: "Wartung Erika Mustermann",
      active: true,
      contactId,
      format: "zugferd" as const,
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer" as const,
      exemptionReason: "",
      lines: lines as never,
      recurrence: "P1Y" as const,
      nextDate: "2026-11-02",
      endDate: null,
      servicePeriod: "laufend" as const,
      mode: "entwurf" as const,
    });
    const angebotsEntwurf = (lines: object[]) => ({
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "",
      note: "",
      lines: lines as never,
    });

    it("nennt in PDF und XML nur den Anteil; Storno, Korrektur und Kopie behalten ihn, die Siegel stimmen", async () => {
      const rechnung = await invoices.finalizeInvoice(actor, (await entwurf([teils, { ...teils, arbeitsanteil: prozent }, melder])).id, kleinunternehmerStand);
      const gespeichert = [
        [null, 2400],
        [6000, null],
        [null, null],
      ];
      expect(await anteile("invoice_lines", "invoice_id", rechnung.id)).toEqual(gespeichert);
      const doppelt = teilsSatz.replace("85,68", "171,36");
      expect(ohneNbsp(rechnung.xml)).toContain(doppelt);
      const text = pdfText(await pdfOf(rechnung));
      if (text !== null) expect(text).toContain(doppelt);

      const korrektur = await invoices.createCorrection(actor, rechnung.id, "2026-11-03");
      expect(await anteile("invoice_lines", "invoice_id", korrektur.id)).toEqual(gespeichert);
      await invoices.deleteDraft(actor, korrektur.id);
      const storno = await invoices.cancelInvoice(actor, rechnung.id, "2026-11-03");
      expect(await anteile("invoice_lines", "invoice_id", storno.id)).toEqual(gespeichert);
      expect(ohneNbsp(storno.xml)).toMatch(/Arbeits-, Maschinen- und Fahrtkosten von [-−]171,36 €/);
      const kopie = await invoices.copyInvoice(actor, rechnung.id, "2026-12-01");
      expect(await anteile("invoice_lines", "invoice_id", kopie.id)).toEqual(gespeichert);

      // Der Anteil gehört zum versiegelten Dokument und ist mit der Rechnung gesperrt
      expect(await sql`select befund from haben_integrity_problems(1000) where zeile in (${rechnung.id}, ${storno.id})`).toEqual([]);
      await expect(sql`update invoice_lines set arbeitsanteil_betrag = 1 where invoice_id = ${rechnung.id} and position = 1`).rejects.toThrow();
    }, 60_000);

    it.each(["invoice_lines", "quote_lines"] as const)("%s: die Datenbank hält den Anteil auch ohne die Anwendung in seinen Grenzen", async (table) => {
      await (table === "invoice_lines" ? entwurf([teils]) : invoices.createQuoteDraft(actor, angebotsEntwurf([teils])));
      for (const [kennzeichen, prozentWert, betragWert] of [
        [true, 0, null],
        [true, 10_001, null],
        [true, null, 0],
        [true, 1, 1],
        [false, 1, null],
        [false, null, 1],
      ] as const)
        await expect(
          sql`update ${sql(table)} set arbeitskosten = ${kennzeichen}, arbeitsanteil_prozent = ${prozentWert}, arbeitsanteil_betrag = ${betragWert}`,
        ).rejects.toThrow(/arbeitsanteil/);
    });

    it("Angebot, Kopie, Auftragsbestätigung und die Rechnungen daraus behalten den Anteil, auch bei einer Teilmenge", async () => {
      const angebot = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, angebotsEntwurf([teils]))).id);
      expect(await anteile("quote_lines", "quote_id", angebot.id)).toEqual([[null, 2400]]);
      const text = pdfText((await quotes.loadQuotePdf(angebot.id))!.pdf);
      if (text !== null) expect(text).toContain(teilsSatz);
      expect(await anteile("quote_lines", "quote_id", (await quotes.copyQuote(actor, angebot.id, "2026-12-01")).id)).toEqual([[null, 2400]]);

      await invoices.setQuoteDecision(actor, angebot.id, "angenommen");
      const ausAngebot = await quotes.quoteToInvoice(actor, angebot.id, "2026-12-01");
      expect(await anteile("invoice_lines", "invoice_id", ausAngebot.id)).toEqual([[null, 2400]]);
      await invoices.deleteDraft(actor, ausAngebot.id);

      const direkt = invoices.orderConfirmationInputSchema.parse({ contactId, issueDate: "2026-12-01", lines: [{ ...teils, arbeitsanteil: prozent }] });
      const { confirmation } = await invoices.createOrderConfirmation(actor, direkt, "2026-12-01", { id: crypto.randomUUID() });
      const [row] = await sql`select document from order_confirmations where id = ${confirmation.id}`;
      expect(row!.document.lines[0]).toMatchObject({ arbeitskosten: true, arbeitsanteil: prozent });
      const teil = await invoices.confirmationToInvoice(actor, confirmation.id, "2026-12-01", { quantities: [{ position: 1, quantity: 1000 }] });
      expect(await anteile("invoice_lines", "invoice_id", teil.id)).toEqual([[6000, null]]);
      const festgeschrieben = await invoices.finalizeInvoice(actor, teil.id, kleinunternehmerStand);
      expect(ohneNbsp(festgeschrieben.xml)).toContain(teilsSatz.replace("85,68", "28,56"));
    }, 60_000);

    it("der Zahlungsplan teilt einen Abschlag nach dem Anteil auf", async () => {
      const angebot = await quotes.finalizeQuote(
        actor,
        (
          await invoices.createQuoteDraft(actor, {
            ...angebotsEntwurf([teils]),
            paymentPlan: [
              { label: "Anzahlung", share: { kind: "prozent", value: 5000 }, due: "" },
              { label: "Rest", share: { kind: "rest" }, due: "" },
            ],
          })
        ).id,
      );
      await invoices.setQuoteDecision(actor, angebot.id, "angenommen");
      const abschlag = await invoices.abschlagFromPlan(actor, angebot.id, "2026-12-01", 0, null);
      // 60,00 € von 120,00 €, davon 60 % Arbeit
      expect(
        (await sql`select unit_price::int as preis, arbeitskosten from invoice_lines where invoice_id = ${abschlag.id} order by position`).map((r) => [
          r.preis,
          r.arbeitskosten,
        ]),
      ).toEqual([
        [3600, true],
        [2400, false],
      ]);
    }, 60_000);

    it("Schlussrechnung: der Abzug eines Abschlags nennt dessen Anteil, auch wenn er nur ein Teil der Position ist", async () => {
      const abschlag = await invoices.finalizeInvoice(
        actor,
        (
          await invoices.createDraft(actor, {
            contactId,
            issueDate: "2026-11-02",
            serviceFrom: null,
            serviceTo: null,
            paymentTermDays: 14,
            format: "zugferd",
            note: "",
            variant: "abschlag",
            advanceType: "anzahlung",
            lines: [{ ...teils, quantity: 1000 }] as never,
          })
        ).id,
        kleinunternehmerStand,
      );
      const { deductedRefs } = await import("./advance-deductions.ts");
      expect(await deductedRefs([{ deductionOf: abschlag.id }])).toEqual([expect.objectContaining({ arbeitskosten: 2856 })]);
    }, 60_000);

    it("die wiederkehrende Rechnung gibt den Anteil an jede Rechnung weiter", async () => {
      await recurring.createRecurring(actor, vorlage([teils, melder]));
      expect((await recurring.runDueRecurring("2026-11-02", kleinunternehmerStand)).created).toBe(1);
      const [erzeugt] = await sql`select id from invoices`;
      expect(await anteile("invoice_lines", "invoice_id", erzeugt!.id)).toEqual([
        [null, 2400],
        [null, null],
      ]);
    }, 60_000);

    it("weist einen Betrag über dem Einzelpreis und einen Anteil ohne Kennzeichen in jedem Beleg zurück", async () => {
      const zuHoch = "Position 2: Der Arbeitsanteil ist höher als der Einzelpreis";
      const ohneKennzeichen = "Position 2: Ein Arbeitsanteil braucht das Kennzeichen für Arbeit, Maschinen und Fahrt";
      const rechnung = { contactId, issueDate: "2026-11-02", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" };
      const bestaetigen = (lines: object[]) =>
        invoices.createOrderConfirmation(actor, invoices.orderConfirmationInputSchema.parse({ contactId, issueDate: "2026-12-01", lines }), "2026-12-01", {
          id: crypto.randomUUID(),
        });
      for (const [falsch, meldung] of [
        [{ ...teils, arbeitsanteil: { kind: "betrag", value: 4001 } }, zuHoch],
        [{ ...teils, arbeitskosten: false }, ohneKennzeichen],
      ] as const) {
        const lines = [melder, falsch];
        const issue = expect.objectContaining({ message: meldung, path: ["lines", 1, "arbeitsanteil"] });
        for (const ergebnis of [
          invoices.draftSchema.safeParse({ ...rechnung, lines }),
          invoices.quoteDraftSchema.safeParse(angebotsEntwurf(lines)),
          invoices.recurringInputSchema.safeParse(vorlage(lines)),
          invoices.recurringPatchSchema.safeParse({ lines }),
        ]) {
          expect(ergebnis.error?.issues).toEqual([issue]);
        }
        await expect(bestaetigen(lines)).rejects.toThrow(`${meldung}.`);
      }
      expect(invoices.draftSchema.safeParse({ ...rechnung, lines: [{ ...teils, arbeitsanteil: { kind: "betrag", value: -2400 } }] }).success).toBe(false);
    });
  });
});
