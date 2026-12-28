import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Weiterberechnungen aus gebuchten Belegen (#1519): Grenze ist der gebuchte Aufwand des Belegs, offene eines Kunden werden
 * ein Rechnungsentwurf. Mit der festgeschriebenen Rechnung sind sie gesperrt, nach Löschen des Entwurfs oder Storno wieder
 * offen; eine Korrektur gibt nichts frei. Alle Daten sind erfunden.
 */

const ACTOR = "test-user";
const HEUTE = "2026-10-05";

describe.skipIf(!testDatabaseUrl)("Weiterberechnungen (Postgres, #1519)", () => {
  let sql: postgres.Sql;
  let recharges: typeof import("./index.ts");
  let documents: typeof import("../belege/documents.ts");
  let cancellation: typeof import("../belege/cancellation.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let nord: string;
  let rhein: string;
  let fileSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    recharges = await import("./index.ts");
    documents = await import("../belege/documents.ts");
    cancellation = await import("../belege/cancellation.ts");
    invoices = await import("../rechnungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(firma: { kontenrahmen?: "SKR03" | "SKR04"; versteuerung?: "ist" | "soll"; kleinunternehmer?: boolean } = {}) {
    await leeren(sql)`truncate document_recharges, document_cancellations, cash_entries, asset_depreciations, assets, journal_lines, journal_entries,
      document_amounts, documents, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, kontenrahmen, versteuerung, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', ${firma.kontenrahmen ?? "SKR03"}, ${firma.versteuerung ?? "ist"}, ${firma.kleinunternehmer ?? false})`;
    nord = await kunde("Nordwerk Software GmbH");
    rhein = await kunde("Rheinpixel GmbH");
  }

  beforeEach(() => reset());

  async function kunde(name: string): Promise<string> {
    const [row] = await sql`insert into contacts (name, strasse, plz, ort, land, email, is_customer)
      values (${name}, 'Hafenstraße 5', '20457', 'Hamburg', 'DE', 'buchhaltung@example.com', true) returning id`;
    return row!.id;
  }

  /** Legt einen Beleg an und bucht ihn, ohne Angabe 90,00 € netto Software */
  async function beleg(felder: Record<string, unknown> = {}, buchen = true): Promise<string> {
    fileSeq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, fileSeq % 256, Math.floor(fileSeq / 256), 19]);
    const { id } = await documents.uploadDocument(ACTOR, { bytes, filename: `beleg-${fileSeq}.jpg` });
    await documents.updateDocument(
      ACTOR,
      id,
      mitKontierung({
        supplierName: "Netzbedarf Vogel GmbH",
        supplierUstId: "",
        invoiceNumber: `R-${fileSeq}`,
        documentDate: "2026-09-15",
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        privateShare: 0,
        reverseCharge: null,
        asset: null,
        amounts: [{ taxRate: 1900, net: 9_000, tax: 1_710 }],
        ...felder,
      }),
    );
    if (buchen) await documents.bookDocument(ACTOR, id);
    return id;
  }

  const angaben = (felder: Partial<import("./index.ts").RechargeInput> = {}): import("./index.ts").RechargeInput => ({
    contactId: nord,
    description: "Softwarelizenz Oktober",
    quantity: 1000,
    unit: "Stk.",
    costCents: 3_000,
    unitPriceCents: 3_000,
    ...felder,
  });
  const anlegen = (documentId: string, felder: Partial<import("./index.ts").RechargeInput> = {}) =>
    recharges.createRecharge(ACTOR, documentId, angaben(felder));
  const abrechnen = (rechargeIds: string[], contactId = nord) => recharges.billRecharges(ACTOR, { contactId, rechargeIds }, HEUTE);
  const amBeleg = async (documentId: string) => (await recharges.rechargesOfDocument(documentId)).recharges;
  const offen = async (contactId = nord) => (await recharges.openRechargesOfContact(contactId)).map((r) => r.id);

  /** Hält `schritt` in einer offenen Transaktion fest, bis `versuch` auf deren Sperre wartet; liefert dessen Ergebnis oder Meldung */
  async function waehrend(schritt: (tx: postgres.TransactionSql) => Promise<unknown>, versuch: () => Promise<unknown>): Promise<unknown> {
    let ergebnis: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${ACTOR}, true)`;
      await schritt(tx);
      ergebnis = versuch().then(
        () => "gelungen",
        (e: Error) => e.message,
      );
      await vi.waitFor(async () => {
        const wartend = await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        expect(wartend.length).toBeGreaterThan(0);
      }, 10_000);
    });
    return ergebnis;
  }

  describe("Grenze", () => {
    it("teilt 10 Stück auf zwei Kunden auf und lehnt eine dritte Zuordnung über den Rest hinaus ab", async () => {
      const id = await beleg({ category: "wareneinkauf", amounts: [{ taxRate: 1900, net: 100_000, tax: 19_000 }] });
      await anlegen(id, { description: "Access Point", quantity: 5000, costCents: 50_000, unitPriceCents: 12_000 });
      await anlegen(id, { contactId: rhein, description: "Access Point", quantity: 5000, costCents: 50_000, unitPriceCents: 11_000 });
      await expect(anlegen(id, { costCents: 1 })).rejects.toThrow("Der Aufwand des Belegs (1.000,00\u00a0€) ist schon ganz aufgeteilt.");
      expect((await recharges.rechargesOfDocument(id)).cost).toBe(100_000);
      expect(await amBeleg(id)).toMatchObject([
        { contactName: "Nordwerk Software GmbH", quantity: 5000, costCents: 50_000, unitPriceCents: 12_000, invoiceId: null },
        { contactName: "Rheinpixel GmbH", quantity: 5000, costCents: 50_000, unitPriceCents: 11_000, invoiceId: null },
      ]);
    });

    it("nennt den freien Rest und zählt beim Ändern den bisherigen Anteil nicht mit", async () => {
      const id = await beleg();
      const a = await anlegen(id, { costCents: 5_000 });
      const zuHoch = "Der Kostenanteil ist zu hoch: Vom Aufwand des Belegs (90,00\u00a0€) sind noch 40,00\u00a0€ frei.";
      await expect(anlegen(id, { costCents: 4_001 })).rejects.toThrow(zuHoch);
      await recharges.updateRecharge(ACTOR, a, angaben({ costCents: 9_000 }));
      await expect(recharges.updateRecharge(ACTOR, a, angaben({ costCents: 9_001 }))).rejects.toThrow("sind noch 90,00\u00a0€ frei");
    });

    it("hält auch bei zwei gleichzeitigen Eingaben", async () => {
      const id = await beleg();
      const zweite = await waehrend(
        async (tx) => {
          await tx`select id from documents where id = ${id} for update`;
          await tx`insert into document_recharges (document_id, contact_id, description, quantity, unit, cost_cents, unit_price_cents, created_by)
            values (${id}, ${rhein}, 'Lizenz', 1000, 'Stk.', 6000, 6000, ${ACTOR})`;
        },
        () => anlegen(id, { costCents: 6_000 }),
      );
      expect(zweite).toContain("sind noch 30,00\u00a0€ frei");
      expect(await amBeleg(id)).toHaveLength(1);
    });

    it("ist ohne Vorsteuerabzug das Brutto", async () => {
      await reset({ kleinunternehmer: true });
      expect((await recharges.rechargesOfDocument(await beleg())).cost).toBe(10_710);
    });

    it("lässt den Privatanteil weg", async () => {
      const id = await beleg({ category: "telefon", privateShare: 50 });
      expect((await recharges.rechargesOfDocument(id)).cost).toBe(4_500);
    });

    it("ist bei Fremdwährung der gebuchte Euro-Betrag", async () => {
      const id = await beleg({
        reverseCharge: "drittland",
        currency: "USD",
        exchangeRate: "1.25",
        exchangeRateDate: "2026-09-15",
        amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 100_000, originalTax: 0 }],
      });
      expect((await recharges.rechargesOfDocument(id)).cost).toBe(80_000);
    });

    it("gibt es nicht bei Entwürfen, Gutschriften und Anlagegütern", async () => {
      const entwurf = await beleg({}, false);
      const gutschrift = await beleg({ amounts: [{ taxRate: 1900, net: -9_000, tax: -1_710 }] });
      const anlage = await beleg({
        category: "anlage",
        asset: { name: "Notebook", kind: "edv", method: "digital", usefulLifeMonths: null },
        amounts: [{ taxRate: 1900, net: 200_000, tax: 38_000 }],
      });
      for (const id of [entwurf, gutschrift, anlage]) {
        expect((await recharges.rechargesOfDocument(id)).cost).toBeNull();
        await expect(anlegen(id)).rejects.toThrow(/nur der Aufwand eines gebuchten Belegs/);
      }
      await expect(anlegen(crypto.randomUUID())).rejects.toThrow("Beleg nicht gefunden.");
    });
  });

  it("prüft Kunde, Einheit, Menge und Beträge", async () => {
    const id = await beleg();
    const [lieferant] = await sql`insert into contacts (name, is_customer, is_supplier) values ('Papier AG', false, true) returning id`;
    await expect(anlegen(id, { contactId: lieferant!.id })).rejects.toThrow();
    await expect(anlegen(id, { unit: "Kiste" })).rejects.toThrow(/Einheit „Kiste“ gibt es nicht/);
    await expect(anlegen(id, { quantity: 0 })).rejects.toThrow();
    await expect(anlegen(id, { costCents: 0 })).rejects.toThrow(/Kostenanteil fehlt/);
    await expect(anlegen(id, { unitPriceCents: 0 })).rejects.toThrow(/Verkaufspreis fehlt/);
    await expect(anlegen(id, { description: " " })).rejects.toThrow(/Bezeichnung fehlt/);
    expect(await amBeleg(id)).toEqual([]);

    // Beim Ändern gilt dasselbe
    const a = await anlegen(id);
    await expect(recharges.updateRecharge(ACTOR, a, angaben({ contactId: lieferant!.id }))).rejects.toThrow(/ist kein Kunde/);
    await expect(recharges.updateRecharge(ACTOR, a, angaben({ unit: "Kiste" }))).rejects.toThrow(/Einheit „Kiste“ gibt es nicht/);
    const neu = { contactId: rhein, description: "Lizenz neu", quantity: 2000, costCents: 2_500, unitPriceCents: 1_500 };
    await recharges.updateRecharge(ACTOR, a, angaben(neu));
    expect(await amBeleg(id)).toMatchObject([{ id: a, ...neu }]);
  });

  describe("abrechnen", () => {
    it("legt aus den offenen eines Kunden einen Entwurf an, auch über mehrere Belege, ohne Lieferant und Einkaufspreis", async () => {
      const erster = await beleg();
      const zweiter = await beleg({ supplierName: "Kabelhandel Sommer" });
      const a = await anlegen(erster, { description: "Softwarelizenz", quantity: 2000, costCents: 3_000, unitPriceCents: 2_500 });
      const b = await anlegen(zweiter, { description: "Patchkabel", costCents: 1_234, unitPriceCents: 1_900 });
      const fremd = await anlegen(erster, { contactId: rhein });
      const { invoiceId } = await abrechnen([b, a]);

      const [invoice] = await sql`select status, contact_id, issue_date::text, net, tax, gross from invoices where id = ${invoiceId}`;
      expect(invoice).toEqual({ status: "draft", contact_id: nord, issue_date: HEUTE, net: 6_900, tax: 1_311, gross: 8_211 });
      const zeilen =
        await sql`select description, detail, quantity, unit, unit_price, tax_rate, net from invoice_lines where invoice_id = ${invoiceId} order by position`;
      expect(zeilen).toEqual([
        { description: "Softwarelizenz", detail: "", quantity: 2000, unit: "Stk.", unit_price: 2_500, tax_rate: 1900, net: 5_000 },
        { description: "Patchkabel", detail: "", quantity: 1000, unit: "Stk.", unit_price: 1_900, tax_rate: 1900, net: 1_900 },
      ]);
      const [ganz] =
        await sql`select to_jsonb(i)::text || coalesce((select string_agg(to_jsonb(l)::text, '') from invoice_lines l where l.invoice_id = i.id), '') as text
        from invoices i where i.id = ${invoiceId}`;
      expect(ganz!.text).not.toMatch(/Netzbedarf|Kabelhandel|1234/);

      expect(await offen()).toEqual([]);
      expect(await offen(rhein)).toEqual([fremd]);
      expect(await recharges.rechargesOfInvoice(invoiceId)).toMatchObject([
        { documentId: erster, supplierName: "Netzbedarf Vogel GmbH", description: "Softwarelizenz" },
        { documentId: zweiter, supplierName: "Kabelhandel Sommer", description: "Patchkabel" },
      ]);
    });

    it("nimmt die Vorgaben des Kunden und bei steuerfreien Umsätzen 0 %", async () => {
      await sql`update contacts set leitweg_id = '04011000-12345-67', language = 'en', payment_term_days = 30, tax_treatment = 'reverse_charge', land = 'AT', ust_id = 'ATU12345675'
        where id = ${nord}`;
      const { invoiceId } = await abrechnen([await anlegen(await beleg())]);
      const [invoice] = await sql`select format, language, payment_term_days, tax_treatment, tax from invoices where id = ${invoiceId}`;
      expect(invoice).toEqual({ format: "xrechnung-cii", language: "en", payment_term_days: 30, tax_treatment: "reverse_charge", tax: 0 });
    });

    it("rechnet nichts zweimal ab, auch nicht bei zwei gleichzeitigen Aufrufen, und nichts von einem anderen Kunden", async () => {
      const id = await beleg();
      const a = await anlegen(id);
      const fremd = await anlegen(id, { contactId: rhein });
      await expect(abrechnen([a, fremd])).rejects.toThrow(/nicht mehr offen oder gehört zu einem anderen Kunden/);
      const ergebnisse = await Promise.allSettled([abrechnen([a]), abrechnen([a])]);
      expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect((await sql`select count(*)::int as n from invoices`)[0]!.n).toBe(1);

      await sql`update contacts set is_customer = false, is_supplier = true where id = ${rhein}`;
      await expect(abrechnen([fremd], rhein)).rejects.toThrow(/ist kein Kunde/);
    });

    it("nennt dem, der währenddessen ändert oder entfernt, den Entwurf", async () => {
      const entwurf = await invoices.createDraft(ACTOR, {
        ...(await invoices.newDraftDefaults(HEUTE)),
        contactId: nord,
        lines: [{ description: "Softwarelizenz", quantity: 1000, unit: "Stk.", unitPrice: 3_000, taxRate: 1900 }],
      });
      const id = await beleg();
      for (const versuch of [(a: string) => recharges.updateRecharge(ACTOR, a, angaben()), (a: string) => recharges.deleteRecharge(ACTOR, a)]) {
        const a = await anlegen(id);
        const meldung = await waehrend(
          (tx) => tx`update document_recharges set invoice_id = ${entwurf.id} where id = ${a}`,
          () => versuch(a),
        );
        expect(meldung).toMatch(/steht auf einem Rechnungsentwurf/);
      }
    });

    it("zählt nur Belege als offen, bei denen noch etwas abzurechnen ist", async () => {
      const [abgerechnet, teils, storniert] = [await beleg(), await beleg(), await beleg()];
      await abrechnen([await anlegen(abgerechnet), await anlegen(teils)]);
      await anlegen(teils, { contactId: rhein });
      await anlegen(storniert);
      await cancellation.cancelDocument(ACTOR, storniert, {}, HEUTE);
      expect([...(await recharges.documentsWithOpenRecharges())]).toEqual([teils]);
    });

    it("auf einem Entwurf gesperrt, mit dem Löschen des Entwurfs wieder offen und löschbar", async () => {
      const a = await anlegen(await beleg());
      const { invoiceId } = await abrechnen([a]);
      await expect(recharges.updateRecharge(ACTOR, a, angaben())).rejects.toThrow(/steht auf einem Rechnungsentwurf/);
      await expect(recharges.deleteRecharge(ACTOR, a)).rejects.toThrow(/steht auf einem Rechnungsentwurf/);
      await invoices.deleteDraft(ACTOR, invoiceId);
      expect(await offen()).toEqual([a]);
      await recharges.deleteRecharge(ACTOR, a);
      expect(await offen()).toEqual([]);
    });

    it("mit der Rechnung in Dienst und Datenbank gesperrt; eine Korrektur gibt nichts frei, ein Storno schon", async () => {
      const a = await anlegen(await beleg());
      const { invoiceId } = await abrechnen([a]);
      const { number } = await invoices.finalizeInvoice(ACTOR, invoiceId, kleinunternehmerStand);
      await expect(recharges.updateRecharge(ACTOR, a, angaben())).rejects.toThrow(`mit der Rechnung ${number} abgerechnet`);
      await expect(sql`update document_recharges set cost_cents = 1 where id = ${a}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`update document_recharges set invoice_id = null where id = ${a}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`delete from document_recharges where id = ${a}`).rejects.toThrow(/unveränderlich/);

      const korrektur = await invoices.createCorrection(ACTOR, invoiceId, HEUTE);
      await expect(abrechnen([a])).rejects.toThrow(/nicht mehr offen/);
      await invoices.deleteDraft(ACTOR, korrektur.id);

      await invoices.cancelInvoice(ACTOR, invoiceId, HEUTE);
      expect(await offen()).toEqual([a]);
      // Ab jetzt änderbar, auch für einen anderen Kunden: Die stornierte Rechnung zeigt sie nicht mehr
      expect(await recharges.rechargesOfInvoice(invoiceId)).toEqual([]);
      await recharges.updateRecharge(ACTOR, a, angaben({ unitPriceCents: 3_500 }));
      const zweite = await abrechnen([a]);
      expect(zweite.invoiceId).not.toBe(invoiceId);
      expect(await recharges.rechargesOfInvoice(zweite.invoiceId)).toMatchObject([{ id: a, unitPriceCents: 3_500 }]);
    });

    it("lehnt einen Kundenwechsel im Entwurf ab und meldet ihn beim Festschreiben", async () => {
      const { invoiceId } = await abrechnen([await anlegen(await beleg())]);
      const entwurf = {
        ...(await invoices.newDraftDefaults(HEUTE)),
        contactId: rhein,
        lines: [{ description: "Softwarelizenz", quantity: 1000, unit: "Stk." as const, unitPrice: 3_000, taxRate: 1900 as const }],
      };
      await expect(invoices.updateDraft(ACTOR, invoiceId, entwurf)).rejects.toThrow(
        "Der Entwurf enthält Weiterberechnungen von Nordwerk Software GmbH; für einen anderen Kunden den Entwurf löschen, an den Weiterberechnungen den Kunden ändern und neu abrechnen.",
      );
      await invoices.updateDraft(ACTOR, invoiceId, { ...entwurf, contactId: nord });
      await sql`update invoices set contact_id = ${rhein} where id = ${invoiceId}`;
      expect(await invoices.finalizeIssues(invoiceId)).toContain(
        "Der Entwurf enthält Weiterberechnungen von Nordwerk Software GmbH; diesen Kunden wählen oder den Entwurf löschen, an den Weiterberechnungen den Kunden ändern und neu abrechnen",
      );
    });
  });

  describe("Storno des Belegs", () => {
    it("lässt Offenes entfallen, auch was erst danach wieder offen würde; Abgerechnetes bleibt", async () => {
      const id = await beleg();
      const a = await anlegen(id);
      const b = await anlegen(id, { contactId: rhein });
      const { invoiceId } = await abrechnen([a]);
      await cancellation.cancelDocument(ACTOR, id, {}, HEUTE);

      expect(await offen(rhein)).toEqual([]);
      await expect(abrechnen([b], rhein)).rejects.toThrow(/nicht mehr offen/);
      await expect(anlegen(id)).rejects.toThrow(/nur der Aufwand eines gebuchten Belegs/);
      const { cost, recharges: zeilen } = await recharges.rechargesOfDocument(id);
      expect(cost).toBeNull();
      expect(zeilen).toMatchObject([
        { id: a, invoiceId, invoiceStatus: "draft" },
        { id: b, invoiceId: null },
      ]);

      await invoices.deleteDraft(ACTOR, invoiceId);
      expect(await offen()).toEqual([]);
    });

    it("jede Neuerfassung nennt, was aus einem stornierten Vorgänger schon auf einer Rechnung steht", async () => {
      const erster = await beleg();
      const a = await anlegen(erster);
      await anlegen(erster, { contactId: rhein });
      await abrechnen([a]);
      const neuErfassen = async (id: string) => {
        await cancellation.cancelDocument(ACTOR, id, {}, HEUTE);
        const neu = await cancellation.reenterDocument(ACTOR, id);
        await documents.bookDocument(ACTOR, neu);
        return neu;
      };
      const zweiter = await neuErfassen(erster);
      const dritter = await neuErfassen(zweiter);
      for (const id of [zweiter, dritter]) expect((await recharges.rechargesOfDocument(id)).fromReplaced.map((r) => r.id)).toEqual([a]);
    });
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: Der Beleg behält Buchung und Siegel, die Rechnung bucht wie eine von Hand", async (kontenrahmen, versteuerung) => {
    await reset({ kontenrahmen, versteuerung });
    const id = await beleg();
    const stand = async () => ({
      zeilen: await sql`select l.account, l.debit, l.credit, l.tax_code from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${id} order by l.account`,
      beleg: await sql`select * from documents where id = ${id}`,
    });
    const vorher = await stand();
    const { invoiceId } = await abrechnen([await anlegen(id, { costCents: 9_000, unitPriceCents: 10_000 })]);
    await invoices.finalizeInvoice(ACTOR, invoiceId, kleinunternehmerStand);
    expect(await stand()).toEqual(vorher);

    const vonHand = await invoices.createDraft(ACTOR, {
      ...(await invoices.newDraftDefaults(HEUTE)),
      contactId: nord,
      lines: [{ description: "Softwarelizenz Oktober", quantity: 1000, unit: "Stk.", unitPrice: 10_000, taxRate: 1900 }],
    });
    await invoices.finalizeInvoice(ACTOR, vonHand.id, kleinunternehmerStand);
    const buchung = (rechnung: string) => sql`select l.account, l.debit, l.credit, l.tax_code from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'invoice' and e.source_id = ${rechnung} order by l.account`;
    const gebucht = await buchung(invoiceId);
    expect(gebucht.length).toBeGreaterThan(0);
    expect(gebucht).toEqual(await buchung(vonHand.id));
  });

  it("steht mit jeder Änderung im Audit-Log", async () => {
    const a = await anlegen(await beleg());
    await recharges.updateRecharge(ACTOR, a, angaben({ unitPriceCents: 3_100 }));
    await recharges.deleteRecharge(ACTOR, a);
    const rows = await sql`select action, actor from audit_log where table_name = 'document_recharges' and row_id = ${a} order by id`;
    expect(rows).toEqual([
      { action: "INSERT", actor: ACTOR },
      { action: "UPDATE", actor: ACTOR },
      { action: "DELETE", actor: ACTOR },
    ]);
  });
});
