import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Abrechenbare Leistungen (#417), zweiter Teil: aus den gewählten offenen Einträgen eines Kunden wird ein Rechnungsentwurf (#1933).
 * Eine Position je Stundensatz, der Zeitraum aus dem ersten und letzten Arbeitstag. Ein Eintrag lässt sich nicht zweimal
 * abrechnen, ist mit der festgeschriebenen Rechnung gesperrt und nach deren Storno wieder frei; eine Korrektur gibt ihn nicht frei.
 * Der Entwurf behält den Kunden der Einträge. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Leistungen abrechnen (Postgres, #417)", () => {
  let sql: postgres.Sql;
  let entries: typeof import("./service-entries.ts");
  let abrechnen: typeof import("./abrechnen.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  const actor = "test-user";
  const heute = "2026-04-01";
  let kunde: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    entries = await import("./service-entries.ts");
    abrechnen = await import("./abrechnen.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate service_entries, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    kunde = await neuerKunde("Nordwerk Software GmbH", 9500);
  });

  async function neuerKunde(name: string, rateCents: number | null) {
    const { id } = await contacts.createContact(actor, {
      kundennummer: "",
      name,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    await sql`update contacts set hourly_rate_cents = ${rateCents} where id = ${id}`;
    return id;
  }

  const eintrag = (overrides: Record<string, unknown> = {}) =>
    entries.createServiceEntry(actor, { contactId: kunde, workedOn: "2026-03-02", minutes: 90, description: "Konzept Datenmodell", ...overrides });

  const offene = async (contactId: string) => (await entries.listServiceEntries({ contactId, status: "offen" })).map((e) => e.id);
  /** Ohne Auswahl alle offenen Einträge des Kunden */
  const abrechnen_ = async (contactId = kunde, entryIds?: string[]) =>
    abrechnen.billServiceEntries(actor, { contactId, entryIds: entryIds ?? (await offene(contactId)) }, heute);
  const entwurfAnzahl = async () => (await sql`select count(*)::int as n from invoices`)[0]!.n;
  const zeilen = (invoiceId: string) =>
    sql`select description, detail, quantity, unit, unit_price, tax_rate, net from invoice_lines where invoice_id = ${invoiceId} order by position`;

  it("legt einen Entwurf an: eine Position, Menge die Summe der abrechenbaren Stunden, Leistungszeitraum erster bis letzter Tag", async () => {
    const erster = await eintrag({ workedOn: "2026-03-02", minutes: 90, project: "Relaunch Shop" });
    // abrechenbare Dauer geht vor der erfassten
    const zweiter = await eintrag({ workedOn: "2026-03-20", minutes: 120, billableMinutes: 90, project: "Relaunch Shop" });
    // nicht abrechenbar, und ein offener Eintrag, den niemand gewählt hat: nicht dabei
    await eintrag({ workedOn: "2026-03-10", minutes: 45, nonBillable: true });
    await eintrag({ workedOn: "2026-04-02", minutes: 60 });

    const { invoiceId, entries: count } = await abrechnen_(kunde, [erster, zweiter]);
    expect(count).toBe(2);
    const [invoice] =
      await sql`select status, contact_id, issue_date::text, service_from::text, service_to::text, net, tax, gross from invoices where id = ${invoiceId}`;
    expect(invoice).toMatchObject({ status: "draft", contact_id: kunde, issue_date: heute, service_from: "2026-03-02", service_to: "2026-03-20" });
    // 3 Std. zu 95,00 € = 285,00 € netto, 19 % USt
    expect(await zeilen(invoiceId)).toEqual([
      {
        description: "Leistungen",
        detail: "Projekt: Relaunch Shop\nEinzelaufstellung im Stundennachweis zu dieser Rechnung (Anlage)",
        quantity: 3000,
        unit: "Std.",
        unit_price: 9500,
        tax_rate: 1900,
        net: 28_500,
      },
    ]);
    expect(invoice).toMatchObject({ net: 28_500, tax: 5_415, gross: 33_915 });

    const liste = await entries.listServiceEntries({});
    expect(liste.filter((e) => e.invoiceId === invoiceId).length).toBe(2);
    expect(liste.find((e) => e.workedOn === "2026-03-10")).toMatchObject({ invoiceId: null, nonBillable: true });
    expect(liste.find((e) => e.workedOn === "2026-04-02")!.invoiceId).toBeNull();
    expect(liste.find((e) => e.workedOn === "2026-03-02")).toMatchObject({ invoiceStatus: "draft", invoiceNumber: null });
    expect((await abrechnen.serviceEntriesOfInvoice(invoiceId)).map((e) => e.workedOn)).toEqual(["2026-03-02", "2026-03-20"]);
  });

  it("beginnt mit Bestellung und Vertrag des Kunden (#688)", async () => {
    await sql`update contacts set buyer_order_reference = 'B-RAHMEN', contract_reference = 'RV-7' where id = ${kunde}`;
    await eintrag();
    const { invoiceId } = await abrechnen_();
    expect(await sql`select buyer_order_reference, contract_reference from invoices where id = ${invoiceId}`).toEqual([
      { buyer_order_reference: "B-RAHMEN", contract_reference: "RV-7" },
    ]);
  });

  it("nennt die Projekte eines Tages in der Reihenfolge ihres Beginns (#2572)", async () => {
    await eintrag({ minutes: undefined, startMinute: 840, endMinute: 900, project: "Nachmittag" });
    await eintrag({ minutes: undefined, startMinute: 540, endMinute: 600, project: "Vormittag" });
    const preview = await abrechnen.previewBilling({ contactId: kunde, entryIds: await offene(kunde) });
    expect(preview.lines[0]!.projects).toEqual(["Vormittag", "Nachmittag"]);
  });

  it("eine Position je Stundensatz; die Menge wird einmal gerundet, nicht je Eintrag", async () => {
    await eintrag({ minutes: 50 });
    await eintrag({ minutes: 50, workedOn: "2026-03-03" });
    await eintrag({ minutes: 60, workedOn: "2026-03-04", hourlyRateCents: 12_000 });
    const { invoiceId } = await abrechnen_();
    // 100 Minuten = 1,667 Std. zu 95,00 €; 60 Minuten = 1 Std. zu 120,00 €
    expect(await zeilen(invoiceId)).toMatchObject([
      { quantity: 1667, unit_price: 9500, net: 15_837 },
      { quantity: 1000, unit_price: 12_000, net: 12_000 },
    ]);
  });

  it("ein Eintrag lässt sich nicht zweimal abrechnen, auch nicht von zwei gleichzeitigen Aufrufen", async () => {
    const id = await eintrag();
    await abrechnen_();
    await expect(abrechnen_(kunde, [id])).rejects.toThrow(/nicht mehr offen/);

    await leeren(sql)`truncate service_entries, invoice_lines, invoices cascade`;
    const neu = await eintrag();
    const ergebnisse = await Promise.allSettled([abrechnen_(kunde, [neu]), abrechnen_(kunde, [neu])]);
    expect(ergebnisse.filter((e) => e.status === "fulfilled").length).toBe(1);
    expect(await entwurfAnzahl()).toBe(1);
  });

  it("fehlt bei einem Eintrag der Stundensatz, wird nichts angelegt", async () => {
    const ohneSatz = await neuerKunde("Rheinpixel GmbH", null);
    await eintrag({ contactId: ohneSatz });
    await expect(abrechnen_(ohneSatz)).rejects.toThrow(/fehlt der Stundensatz/);
    expect((await sql`select count(*)::int as n from invoices`)[0]!.n).toBe(0);
    expect((await entries.listServiceEntries({}))[0]!.invoiceId).toBeNull();
  });

  it("ohne Auswahl und für einen Lieferanten kein Entwurf", async () => {
    await expect(abrechnen_(kunde, [])).rejects.toThrow(/mindestens einen Eintrag/);
    const [lieferant] = await sql`insert into contacts (name, is_customer, is_supplier) values ('Papier AG', false, true) returning id`;
    await expect(abrechnen_(lieferant!.id, [await eintrag()])).rejects.toThrow();
    expect(await entwurfAnzahl()).toBe(0);
  });

  it("rechnet nur die gewählten Einträge ab; die übrigen bleiben offen und lassen sich danach abrechnen (#1933)", async () => {
    const a = await eintrag({ workedOn: "2026-03-02", minutes: 60, description: "Konzept" });
    const b = await eintrag({ workedOn: "2026-03-03", minutes: 120, description: "Umsetzung" });
    const c = await eintrag({ workedOn: "2026-03-04", minutes: 30, description: "Abstimmung" });

    const erste = await abrechnen_(kunde, [c, a, a]);
    expect(erste.entries).toBe(2);
    const [invoice] = await sql`select service_from::text, service_to::text, net from invoices where id = ${erste.invoiceId}`;
    // 1,5 Std. zu 95,00 € = 142,50 €; der Zeitraum folgt den gewählten Einträgen
    expect(invoice).toMatchObject({ service_from: "2026-03-02", service_to: "2026-03-04", net: 14_250 });
    expect((await entries.getServiceEntry(b))!.invoiceId).toBeNull();
    expect(await offene(kunde)).toEqual([b]);

    const zweite = await abrechnen_();
    expect(zweite.entries).toBe(1);
    expect((await entries.getServiceEntry(b))!.invoiceId).toBe(zweite.invoiceId);
  });

  it("nimmt keinen Eintrag, der nicht offen und abrechenbar bei diesem Kunden liegt, und rechnet dann gar nichts ab (#1933)", async () => {
    const gut = await eintrag({ workedOn: "2026-03-02" });
    const anderer = await neuerKunde("Rheinpixel GmbH", 8000);
    const fremd = await eintrag({ contactId: anderer, workedOn: "2026-03-03" });
    const intern = await eintrag({ workedOn: "2026-03-04", nonBillable: true });
    const gebucht = await eintrag({ workedOn: "2026-03-05" });
    await abrechnen_(kunde, [gebucht]);
    const geloescht = await eintrag({ workedOn: "2026-03-06" });
    await entries.deleteServiceEntry(actor, geloescht);

    for (const schlecht of [fremd, intern, gebucht, geloescht]) {
      await expect(abrechnen_(kunde, [gut, schlecht])).rejects.toThrow(/nicht mehr offen und abrechenbar/);
      await expect(abrechnen.previewBilling({ contactId: kunde, entryIds: [gut, schlecht] })).rejects.toThrow(/nicht mehr offen und abrechenbar/);
    }
    expect(await entwurfAnzahl()).toBe(1);
    expect(await offene(kunde)).toEqual([gut]);
    expect((await entries.getServiceEntry(fremd))!.invoiceId).toBeNull();
  });

  it("auf einem Entwurf ist der Eintrag nicht änderbar und nicht löschbar; löscht man den Entwurf, ist er wieder frei", async () => {
    const id = await eintrag();
    const { invoiceId } = await abrechnen_();
    const neu = { contactId: kunde, workedOn: "2026-03-02", minutes: 30, description: "x" };
    await expect(entries.updateServiceEntry(actor, id, neu)).rejects.toThrow(/Rechnungsentwurf/);
    await expect(entries.deleteServiceEntry(actor, id)).rejects.toThrow(/Rechnungsentwurf/);

    await invoices.deleteDraft(actor, invoiceId);
    expect((await entries.getServiceEntry(id))!.invoiceId).toBeNull();
    await entries.updateServiceEntry(actor, id, neu);
    // und wieder abrechenbar
    expect((await abrechnen_()).entries).toBe(1);
  });

  it("von außen erneut gesendet: ein abgerechneter Eintrag bleibt, wie er ist, ohne Fehler", async () => {
    const { id } = await entries.upsertExternalServiceEntry(actor, {
      contactId: kunde,
      workedOn: "2026-03-02",
      minutes: 60,
      source: "kimai",
      externalId: "17",
    });
    await abrechnen_();
    const erneut = await entries.upsertExternalServiceEntry(actor, {
      contactId: kunde,
      workedOn: "2026-03-02",
      minutes: 120,
      source: "kimai",
      externalId: "17",
    });
    expect(erneut).toEqual({ id, created: false });
    expect((await entries.getServiceEntry(id))!.minutes).toBe(60);
  });

  describe("festgeschriebene Rechnung", () => {
    it("sperrt den Eintrag: Dienst und Datenbank lehnen Ändern und Löschen ab", async () => {
      const id = await eintrag();
      const { invoiceId } = await abrechnen_();
      const final = await invoices.finalizeInvoice(actor, invoiceId, kleinunternehmerStand);
      expect(await entries.getServiceEntry(id)).toMatchObject({ invoiceId, invoiceNumber: final.number, invoiceStatus: "final" });

      await expect(entries.updateServiceEntry(actor, id, { contactId: kunde, workedOn: "2026-03-02", minutes: 30, description: "x" })).rejects.toThrow(
        new RegExp(`Rechnung ${final.number}`),
      );
      await expect(entries.deleteServiceEntry(actor, id)).rejects.toThrow(/abgerechnet/);
      // die Datenbank sperrt auch ohne den Dienst, jedes der geschützten Felder
      await expect(sql`update service_entries set minutes = 30 where id = ${id}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`update service_entries set hourly_rate_cents = 1 where id = ${id}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`update service_entries set description = 'x' where id = ${id}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`update service_entries set invoice_id = null where id = ${id}`).rejects.toThrow(/unveränderlich/);
      // auch die Kennung aus der Zeiterfassung: sonst legte ein erneuter Abruf den Eintrag ein zweites Mal an
      await expect(sql`update service_entries set external_source = 'kimai', external_id = '9' where id = ${id}`).rejects.toThrow(/unveränderlich/);
      await expect(sql`delete from service_entries where id = ${id}`).rejects.toThrow(/nicht löschen/);
    });

    it("nach dem Storno ist der Eintrag wieder offen, änderbar und lässt sich neu abrechnen", async () => {
      const id = await eintrag();
      const { invoiceId } = await abrechnen_();
      await invoices.finalizeInvoice(actor, invoiceId, kleinunternehmerStand);
      await invoices.cancelInvoice(actor, invoiceId, heute);

      expect(await entries.getServiceEntry(id)).toMatchObject({ invoiceId: null, invoiceNumber: null, invoiceStatus: null });
      expect((await entries.listServiceEntries({ status: "offen" })).map((e) => e.id)).toEqual([id]);
      await entries.updateServiceEntry(actor, id, { contactId: kunde, workedOn: "2026-03-02", minutes: 60, description: "korrigiert" });

      const zweite = await abrechnen_();
      expect(zweite.invoiceId).not.toBe(invoiceId);
      expect((await entries.getServiceEntry(id))!.invoiceId).toBe(zweite.invoiceId);
    });

    it("eine Korrektur gibt den Eintrag nicht frei", async () => {
      const id = await eintrag();
      const { invoiceId } = await abrechnen_();
      await invoices.finalizeInvoice(actor, invoiceId, kleinunternehmerStand);
      await invoices.createCorrection(actor, invoiceId, heute);
      expect((await entries.getServiceEntry(id))!.invoiceId).toBe(invoiceId);
      await expect(abrechnen_(kunde, [id])).rejects.toThrow(/nicht mehr offen/);
    });
  });

  describe("Kundenwechsel im Entwurf", () => {
    // Die Einträge gehören dem Kunden, für den abgerechnet wurde. Ginge der Entwurf an einen anderen Kunden, wären sie
    // nach dem Festschreiben dort abgerechnet und gesperrt.
    const entwurf = async (contactId: string | null, note = "") => ({
      ...(await invoices.newDraftDefaults(heute)),
      contactId,
      note,
      serviceFrom: "2026-03-02",
      serviceTo: "2026-03-02",
      lines: [{ description: "Leistungen", quantity: 1500, unit: "Std." as const, unitPrice: 9500, taxRate: 1900 as const }],
    });

    it("lehnt einen anderen Kunden ab, solange Leistungen verknüpft sind; ohne Wechsel lässt sich speichern", async () => {
      const id = await eintrag();
      const { invoiceId } = await abrechnen_();
      const anderer = await neuerKunde("Rheinpixel GmbH", 8000);

      await expect(invoices.updateDraft(actor, invoiceId, await entwurf(anderer))).rejects.toThrow(
        "Der Entwurf enthält Leistungen von Nordwerk Software GmbH; für einen anderen Kunden den Entwurf löschen, an den Einträgen den Kunden ändern und neu abrechnen.",
      );
      // auch kein Entwurf ohne Kunden, der danach einen anderen bekäme
      await expect(invoices.updateDraft(actor, invoiceId, await entwurf(null))).rejects.toThrow(/enthält Leistungen von Nordwerk Software GmbH/);
      expect((await sql`select contact_id from invoices where id = ${invoiceId}`)[0]!.contact_id).toBe(kunde);

      await invoices.updateDraft(actor, invoiceId, await entwurf(kunde, "geändert"));
      expect((await sql`select note from invoices where id = ${invoiceId}`)[0]!.note).toBe("geändert");
      expect((await entries.getServiceEntry(id))!.invoiceId).toBe(invoiceId);
    });

    it("Festschreiben meldet Leistungen eines anderen Kunden, auch in einem früher umgestellten Entwurf", async () => {
      await eintrag();
      const { invoiceId } = await abrechnen_();
      const anderer = await neuerKunde("Rheinpixel GmbH", 8000);
      // So stehen Entwürfe da, deren Kunde vor der Sperre gewechselt wurde
      await sql`update invoices set contact_id = ${anderer} where id = ${invoiceId}`;

      const meldung =
        "Der Entwurf enthält Leistungen von Nordwerk Software GmbH; diesen Kunden wählen oder den Entwurf löschen, an den Einträgen den Kunden ändern und neu abrechnen";
      expect(await invoices.finalizeIssues(invoiceId)).toContain(meldung);
      await expect(invoices.finalizeInvoice(actor, invoiceId, kleinunternehmerStand)).rejects.toThrow(meldung);
      expect((await sql`select status from invoices where id = ${invoiceId}`)[0]!.status).toBe("draft");

      // zurück zum Kunden der Leistungen geht, dann lässt sich festschreiben
      await invoices.updateDraft(actor, invoiceId, await entwurf(kunde));
      expect((await invoices.finalizeInvoice(actor, invoiceId, kleinunternehmerStand)).status).toBe("final");
    });
  });

  it("der Entwurf übernimmt Format, Sprache und Skonto des Kunden wie der Rechnungseditor", async () => {
    await sql`update contacts set leitweg_id = '04011000-12345-67', language = 'en', skonto = '[{"days":7,"percent":200}]'::jsonb where id = ${kunde}`;
    await eintrag();
    const { invoiceId } = await abrechnen_();
    const [invoice] = await sql`select format, language, skonto from invoices where id = ${invoiceId}`;
    expect(invoice).toMatchObject({ format: "xrechnung-cii", language: "en", skonto: [{ days: 7, percent: 200 }] });
  });

  it("der Entwurf übernimmt die Vorgabe der Lieferanschriften als Kopie, ohne Vorgabe keine (#913)", async () => {
    const lager = { name: "Nordwerk Lager", adresszusatz: "Tor 3", strasse: "Lagerweg 7", plz: "80331", ort: "München", land: "DE" };
    await sql`update contacts set lieferanschriften = ${JSON.stringify([{ ...lager, vorgabe: false }])}::jsonb where id = ${kunde}`;
    await eintrag();
    const ohne = (await abrechnen_()).invoiceId;
    expect((await sql`select delivery_address from invoices where id = ${ohne}`)[0]?.delivery_address).toBeNull();

    await sql`update contacts set lieferanschriften = ${JSON.stringify([{ ...lager, vorgabe: true }])}::jsonb where id = ${kunde}`;
    await eintrag({ workedOn: "2026-03-03" });
    const mit = (await abrechnen_()).invoiceId;
    expect((await sql`select delivery_address from invoices where id = ${mit}`)[0]?.delivery_address).toEqual(lager);
  });

  // Der Nachweis hängt erst beim Festschreiben an, die Position nennt ihn schon im Entwurf (§ 31 Abs. 1 UStDV, #2398)
  it.each([
    {
      language: "de",
      description: "Leistungen",
      mitProjekt: "Projekt: Relaunch Shop, Wartung\nEinzelaufstellung im Stundennachweis zu dieser Rechnung (Anlage)",
      ohneProjekt: "Einzelaufstellung im Stundennachweis zu dieser Rechnung (Anlage)",
    },
    {
      language: "en",
      description: "Services",
      mitProjekt: "Project: Relaunch Shop, Wartung\nItemised in the timesheet attached to this invoice",
      ohneProjekt: "Itemised in the timesheet attached to this invoice",
    },
  ])(
    "die Position nennt den Stundennachweis als Anlage, in der Sprache des Entwurfs ($language), mit und ohne Projekt (#2398)",
    async ({ language, description, mitProjekt, ohneProjekt }) => {
      await sql`update contacts set language = ${language} where id = ${kunde}`;
      await eintrag({ project: "Relaunch Shop" });
      await eintrag({ project: "Wartung", workedOn: "2026-03-03" });
      // anderer Satz, kein Projekt: eigene Position nur mit dem Verweis
      await eintrag({ workedOn: "2026-03-04", hourlyRateCents: 12_000 });
      const { invoiceId } = await abrechnen_();
      expect((await zeilen(invoiceId)).map(({ description, detail }) => ({ description, detail }))).toEqual([
        { description, detail: mitProjekt },
        { description, detail: ohneProjekt },
      ]);
    },
  );

  it("der Entwurf wählt den einzigen aktiven Ansprechpartner, bei zweien keinen (#1335)", async () => {
    const { createContactPerson, setContactPersonActive } = await import("../stammdaten/contact-persons.ts");
    const erika = await createContactPerson(actor, kunde, { name: "Erika Musterfrau" });
    const alt = await createContactPerson(actor, kunde, { name: "Alt Ausgeschieden" });
    await setContactPersonActive(actor, alt, false);
    await eintrag();
    const ersterEntwurf = (await abrechnen_()).invoiceId;
    expect((await sql`select contact_person_id from invoices where id = ${ersterEntwurf}`)[0]?.contact_person_id).toBe(erika);

    await createContactPerson(actor, kunde, { name: "Max Beispiel" });
    await eintrag({ workedOn: "2026-03-03" });
    const zweiterEntwurf = (await abrechnen_()).invoiceId;
    expect((await sql`select contact_person_id from invoices where id = ${zweiterEntwurf}`)[0]?.contact_person_id).toBeNull();
  });

  it("der Entwurf wählt bei mehreren aktiven Ansprechpartnern den Standard (#3880)", async () => {
    const { createContactPerson } = await import("../stammdaten/contact-persons.ts");
    await createContactPerson(actor, kunde, { name: "Erika Musterfrau" });
    const max = await createContactPerson(actor, kunde, { name: "Max Beispiel", isDefault: true });
    await eintrag();
    const { invoiceId } = await abrechnen_();
    expect((await sql`select contact_person_id from invoices where id = ${invoiceId}`)[0]?.contact_person_id).toBe(max);
  });

  it("Filter nach Stand: offen, abgerechnet, nicht abrechenbar", async () => {
    const offen = await eintrag({ workedOn: "2026-02-10" });
    const nicht = await eintrag({ workedOn: "2026-02-11", nonBillable: true });
    const abgerechnet = await eintrag({ workedOn: "2026-03-05" });
    await abrechnen_(kunde, [abgerechnet]);
    const ids = async (status: "offen" | "abgerechnet" | "nicht-abrechenbar") => (await entries.listServiceEntries({ status })).map((e) => e.id);
    expect(await ids("offen")).toEqual([offen]);
    expect(await ids("abgerechnet")).toEqual([abgerechnet]);
    expect(await ids("nicht-abrechenbar")).toEqual([nicht]);
  });

  it("die Vorschau legt nichts an und zählt Einträge ohne Satz", async () => {
    const mit = await eintrag();
    await eintrag({ workedOn: "2026-03-03", minutes: 30 });
    const ohneSatz = await neuerKunde("Rheinpixel GmbH", null);
    const ohne = await eintrag({ contactId: ohneSatz });
    // Nur der gewählte Eintrag zählt, nicht der zweite des Kunden
    expect(await abrechnen.previewBilling({ contactId: kunde, entryIds: [mit] })).toMatchObject({
      entries: 1,
      minutes: 90,
      net: 14_250,
      withoutRate: 0,
      from: "2026-03-02",
      to: "2026-03-02",
    });
    expect(await abrechnen.previewBilling({ contactId: ohneSatz, entryIds: [ohne] })).toMatchObject({ entries: 0, withoutRate: 1 });
    expect(await entwurfAnzahl()).toBe(0);
  });

  it("die Kontaktseite: Zahl der Einträge und offene, abrechenbare Zeit des Kunden (#1557)", async () => {
    const leer = await neuerKunde("Rheinpixel GmbH", null);
    expect(await entries.serviceSummaryOfContact(leer)).toEqual({ entries: 0, openMinutes: 0 });

    await eintrag({ workedOn: "2026-03-02", minutes: 90 });
    await abrechnen_();
    // offen: die erfasste Dauer, oder die abrechenbare, wenn sie abweicht; nicht abrechenbar zählt nicht
    await eintrag({ workedOn: "2026-04-01", minutes: 60 });
    await eintrag({ workedOn: "2026-04-02", minutes: 100, billableMinutes: 30 });
    await eintrag({ workedOn: "2026-04-03", minutes: 45, nonBillable: true });
    await eintrag({ contactId: leer, workedOn: "2026-04-01", minutes: 15 });
    expect(await entries.serviceSummaryOfContact(kunde)).toEqual({ entries: 4, openMinutes: 90 });
  });
});
