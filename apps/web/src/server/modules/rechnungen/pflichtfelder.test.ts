import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

// Pflichtfelder am Artikel (#1142): Ohne Wert lässt sich eine Rechnung nicht festschreiben, egal woher der Entwurf kommt
describe.skipIf(!testDatabaseUrl)("Pflichtfelder am Artikel (Postgres, #1142)", () => {
  let rechnungen: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate recurring_invoices, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, articles, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "10001",
      name: "Hausverwaltung Beispiel GmbH",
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
    await notebookAnlegen({});
  });

  const notebook = { number: "NB-14", description: "Notebook 14 Zoll", unit: "Stk.", unitPrice: 149_900, taxRate: 1900 as const };
  const notebookAnlegen = (patch: object) =>
    stammdaten.createArticle(actor, { ...notebook, requiredFields: ["Seriennummer"], ...patch } as Parameters<typeof stammdaten.createArticle>[1]);
  const position = (detail = "", patch: object = {}) => ({
    description: notebook.description,
    detail,
    itemNumber: notebook.number,
    quantity: 1000,
    unit: "Stk." as const,
    unitPrice: notebook.unitPrice,
    taxRate: 1900 as const,
    ...patch,
  });
  const entwurf = (lines: object[], patch: object = {}) =>
    rechnungen.createDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      serviceFrom: "2026-11-02",
      serviceTo: null,
      note: "",
      paymentTermDays: 14,
      format: "zugferd",
      lines: lines as never,
      ...patch,
    });
  const fehlt = (nr: number | string, feld = "Seriennummer") => `Position ${nr} („Notebook 14 Zoll“): ${feld} fehlt`;

  describe("Rechnung", () => {
    it("lässt sich ohne Wert nicht festschreiben; die Meldung nennt Position und Feld", async () => {
      const draft = await entwurf([position("Seriennummer: A1"), position("16 GB Arbeitsspeicher\nSeriennummer:")]);
      expect(await rechnungen.finalizeIssues(draft.id)).toEqual([fehlt(2)]);
      await expect(rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(`Noch nicht bereit: ${fehlt(2)}.`);
      expect(await sql`select status, number from invoices`).toEqual([{ status: "draft", number: null }]);
    });

    it("zwei Positionen desselben Artikels behalten ihre eigenen Werte, auch in der E-Rechnung (BT-154)", async () => {
      const draft = await entwurf([position("Seriennummer: A1"), position("Seriennummer: B2")]);
      const final = await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      const zeilen = await sql`select detail from invoice_lines where invoice_id = ${final.id} order by position`;
      expect(zeilen.map((zeile) => zeile.detail)).toEqual(["Seriennummer: A1", "Seriennummer: B2"]);
      expect(final.xml!.match(/<ram:Description>Seriennummer[^<]*<\/ram:Description>/g)).toEqual([
        "<ram:Description>Seriennummer: A1</ram:Description>",
        "<ram:Description>Seriennummer: B2</ram:Description>",
      ]);
    });

    it("nennt gegliederte Nummern und jedes fehlende Feld", async () => {
      await sql`update articles set required_fields = ${["Seriennummer", "Inventarnummer"]}`;
      const draft = await entwurf([position("Seriennummer: A1", { heading: "Geräte" }), position()], { groupedNumbering: true });
      expect(await rechnungen.finalizeIssues(draft.id)).toEqual([fehlt("1.1", "Inventarnummer"), fehlt("1.2"), fehlt("1.2", "Inventarnummer")]);
    });

    it("nennt bei vielen fehlenden Feldern nur die ersten und kürzt eine lange Bezeichnung", async () => {
      await sql`update articles set required_fields = ${Array.from({ length: 10 }, (_, i) => `Feld ${i}`)}`;
      const draft = await entwurf(Array.from({ length: 30 }, () => position("", { description: "N".repeat(500) })));
      const issues = await rechnungen.finalizeIssues(draft.id);
      expect(issues).toHaveLength(21);
      expect(issues[0]).toBe(`Position 1 („${"N".repeat(79)}…“): Feld 0 fehlt`);
      expect(issues.at(-1)).toBe("weitere Pflichtfelder fehlen");
      const genau = await entwurf([position(), position()]);
      expect(await rechnungen.finalizeIssues(genau.id)).toHaveLength(20);
    });

    it("ohne Pflichtfelder, ohne Artikelnummer und bei archiviertem Artikel bleibt alles wie bisher", async () => {
      const maus = await stammdaten.createArticle(actor, { ...notebook, number: "M-1", description: "Maus" });
      expect(maus.requiredFields).toEqual([]);
      const draft = await entwurf([position("", { itemNumber: "M-1", description: "Maus" }), position("", { itemNumber: "" })]);
      expect(await rechnungen.finalizeIssues(draft.id)).toEqual([]);

      const [artikel] = await stammdaten.listArticles({ q: "NB-14" });
      const mitArtikel = await entwurf([position()]);
      expect(await rechnungen.finalizeIssues(mitArtikel.id)).toEqual([fehlt(1)]);
      await stammdaten.setArticleArchived(actor, artikel!.id, true);
      expect(await rechnungen.finalizeIssues(mitArtikel.id)).toEqual([]);
    });

    it("eine Stornorechnung verlangt nichts, auch wenn der Artikel sein Pflichtfeld erst danach bekam", async () => {
      await sql`update articles set required_fields = '{}'`;
      const final = await rechnungen.finalizeInvoice(actor, (await entwurf([position()])).id, kleinunternehmerStand);
      await sql`update articles set required_fields = ${["Seriennummer"]}`;
      expect(await rechnungen.cancelInvoice(actor, final.id, "2026-11-03")).toMatchObject({ kind: "storno", status: "final" });
    });

    it("die Kopie für die nächste Rechnung kommt ohne die Werte, der Ersatz behält sie", async () => {
      const final = await rechnungen.finalizeInvoice(actor, (await entwurf([position("16 GB\nSeriennummer: A1")])).id, kleinunternehmerStand);
      const kopie = await rechnungen.copyInvoice(actor, final.id, "2026-11-03");
      const detail = async (id: string) => (await sql`select detail from invoice_lines where invoice_id = ${id}`)[0]!.detail;
      expect(await detail(kopie.id)).toBe("16 GB");

      await rechnungen.cancelInvoice(actor, final.id, "2026-11-03");
      const ersatz = await rechnungen.copyInvoice(actor, final.id, "2026-11-03", { replacement: true });
      expect(await detail(ersatz.id)).toBe("16 GB\nSeriennummer: A1");
    });
  });

  describe("Wiederkehrende Rechnung", () => {
    const vorlage = (patch: object = {}) => ({
      name: "Mietgerät",
      active: true,
      contactId,
      format: "zugferd" as const,
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer" as const,
      exemptionReason: "",
      taxDetails: null,
      lines: [position()],
      recurrence: "P1M",
      nextDate: "2026-11-01",
      endDate: null,
      servicePeriod: "laufend" as const,
      mode: "festschreiben" as const,
      ...patch,
    });

    it("zum Festschreiben lässt sie sich ohne Wert nicht speichern, als Entwurf schon", async () => {
      await expect(rechnungen.createRecurring(actor, vorlage())).rejects.toThrow(fehlt(1));
      const alsEntwurf = await rechnungen.createRecurring(actor, vorlage({ mode: "entwurf" }));
      await expect(rechnungen.updateRecurring(actor, alsEntwurf.id, vorlage())).rejects.toThrow(fehlt(1));
      const mitWert = await rechnungen.updateRecurring(actor, alsEntwurf.id, vorlage({ lines: [position("Seriennummer: A1")] }));
      expect(mitWert.mode).toBe("festschreiben");
    });

    it("anhalten lässt sie sich auch ohne die Angabe, wieder aktivieren nicht", async () => {
      await sql`update articles set required_fields = '{}'`;
      const { id } = await rechnungen.createRecurring(actor, vorlage());
      await sql`update articles set required_fields = ${["Seriennummer"]}`;
      expect(await rechnungen.updateRecurring(actor, id, vorlage({ active: false }))).toMatchObject({ active: false, mode: "festschreiben" });
      await expect(rechnungen.updateRecurring(actor, id, vorlage())).rejects.toThrow(fehlt(1));
    });

    it("bekommt der Artikel sein Pflichtfeld erst später, bleibt der Entwurf stehen und die Vorlage nennt den Grund", async () => {
      await sql`update articles set required_fields = '{}'`;
      const created = await rechnungen.createRecurring(actor, vorlage());
      await sql`update articles set required_fields = ${["Seriennummer"]}`;
      const result = await rechnungen.runDueRecurring("2026-11-01", kleinunternehmerStand);
      expect(result).toMatchObject({ created: 1, finalized: 0 });
      expect(await sql`select status from invoices`).toEqual([{ status: "draft" }]);
      const [after] = await sql`select last_error from recurring_invoices where id = ${created.id}`;
      expect(after!.last_error).toContain(`als Entwurf angelegt, Festschreiben fehlgeschlagen: Noch nicht bereit: ${fehlt(1)}.`);
    });
  });

  describe("Artikel", () => {
    it("Pflichtfelder brauchen eine Artikelnummer, beim Anlegen, Ändern und beim Leeren der Nummer", async () => {
      const ohneNummer = /Pflichtfelder brauchen eine Artikelnummer/;
      await expect(notebookAnlegen({ number: "" })).rejects.toThrow(ohneNummer);
      const [artikel] = await stammdaten.listArticles();
      await expect(stammdaten.patchArticle(actor, artikel!.id, { number: "" })).rejects.toThrow(ohneNummer);
      const geleert = await stammdaten.patchArticle(actor, artikel!.id, { number: "", requiredFields: [] });
      expect(geleert).toMatchObject({ number: "", requiredFields: [] });
    });

    it("prüft die Namen und lässt die Felder stehen, wenn eine Änderung sie nicht nennt", async () => {
      for (const requiredFields of [["Nr.: alt"], ["Farbe", "farbe"], [""], Array.from({ length: 11 }, (_, i) => `Feld ${i}`)]) {
        expect(stammdaten.articleInputSchema.safeParse({ ...notebook, requiredFields }).success).toBe(false);
      }
      const [artikel] = await stammdaten.listArticles();
      const geaendert = await stammdaten.patchArticle(actor, artikel!.id, { unitPrice: 139_900 });
      expect(geaendert).toMatchObject({ unitPrice: 139_900, requiredFields: ["Seriennummer"] });
    });
  });
});
