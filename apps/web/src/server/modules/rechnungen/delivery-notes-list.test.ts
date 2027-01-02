import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Liste aller Lieferscheine unter Verkauf (#2927) */
describe.skipIf(!testDatabaseUrl)("Liste der Lieferscheine (Postgres)", () => {
  let list: typeof import("./delivery-notes-list.ts");
  let notes: typeof import("./delivery-notes.ts");
  let changes: typeof import("./delivery-note-changes.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const lines = [{ description: "Messgerät MX-200", quantity: 4_000, unit: "Stk." as const, unitPrice: 12_000, taxRate: 1900 as const }];

  beforeAll(async () => {
    sql = await setupTestDb();
    list = await import("./delivery-notes-list.ts");
    notes = await import("./delivery-notes.ts");
    changes = await import("./delivery-note-changes.ts");
    confirmations = await import("./order-confirmations.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate delivery_notes, delivery_note_drafts, order_confirmations, contact_versions, contacts, company, order_confirmation_number_counters, delivery_note_number_counters cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
  });

  async function bestaetigung(name: string) {
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
      name,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const parsed = confirmations.directConfirmationSchema.parse({ contactId, issueDate: "2026-10-02", lines });
    return (await confirmations.createOrderConfirmation(actor, parsed, "2026-10-02", { id: crypto.randomUUID() })).confirmation;
  }

  async function festgeschrieben(confirmationId: string, tag: string) {
    const { id } = await notes.createDeliveryNoteDraft(actor, confirmationId, tag);
    await notes.finalizeDeliveryNote(actor, id);
    return id;
  }

  const zeilen = (page: Awaited<ReturnType<typeof list.listAllDeliveryNotes>>) =>
    page.data.map((n) => [n.number ?? n.replacesNumber, n.status, n.customer, n.confirmationNumber, n.cancelled, n.replacedBy]);

  it("Entwürfe zuerst, dann nach Nummer absteigend; mit Kunde, Auftragsbestätigung, Storno und Ersatz", async () => {
    expect(await list.listAllDeliveryNotes({ limit: 50, offset: 0 })).toEqual({ data: [], total: 0, limit: 50, offset: 0 });
    expect(await list.deliveryNoteCount()).toBe(0);
    const nordwerk = await bestaetigung("Nordwerk Software GmbH");
    const rheinpixel = await bestaetigung("Rheinpixel GmbH");
    const erster = await festgeschrieben(nordwerk.id, "2026-10-05");
    const zweiter = await festgeschrieben(rheinpixel.id, "2026-10-06");
    await changes.cancelDeliveryNote(actor, erster, "2026-10-07");
    const korrektur = await changes.correctDeliveryNote(actor, zweiter, "2026-10-08");
    await notes.finalizeDeliveryNote(actor, korrektur.id);
    // Neuer Entwurf und eine offene Korrektur des neuen Lieferscheins
    await notes.createDeliveryNoteDraft(actor, nordwerk.id, "2026-10-09");
    await changes.correctDeliveryNote(actor, korrektur.id, "2026-10-10");

    const seite = await list.listAllDeliveryNotes({ limit: 50, offset: 0 });
    expect(seite.total).toBe(5);
    expect(zeilen(seite)).toEqual([
      ["LS-2026-003", "draft", "Rheinpixel GmbH", "AB-2026-002", null, null],
      [null, "draft", "Nordwerk Software GmbH", "AB-2026-001", null, null],
      ["LS-2026-003", "final", "Rheinpixel GmbH", "AB-2026-002", null, null],
      ["LS-2026-002", "final", "Rheinpixel GmbH", "AB-2026-002", null, "LS-2026-003"],
      ["LS-2026-001", "final", "Nordwerk Software GmbH", "AB-2026-001", "2026-10-07", null],
    ]);
    expect(seite.data[4]).toMatchObject({ confirmationId: nordwerk.id, deliveryDate: "2026-10-05", issueDate: "2026-10-05" });
    expect(await list.deliveryNoteCount()).toBe(5);

    // Seiten über die Grenze zwischen Entwürfen und festgeschriebenen
    expect(zeilen(await list.listAllDeliveryNotes({ limit: 2, offset: 1 })).map((z) => z.slice(0, 2))).toEqual([
      [null, "draft"],
      ["LS-2026-003", "final"],
    ]);
    expect(zeilen(await list.listAllDeliveryNotes({ limit: 2, offset: 4 })).map((z) => z.slice(0, 2))).toEqual([["LS-2026-001", "final"]]);
  });

  it("sucht in Nummer, Kunde und Nummer der Auftragsbestätigung, auch in Entwürfen", async () => {
    const nordwerk = await bestaetigung("Nordwerk Software GmbH");
    const rheinpixel = await bestaetigung("Rheinpixel GmbH");
    await festgeschrieben(nordwerk.id, "2026-10-05");
    await festgeschrieben(rheinpixel.id, "2026-10-06");
    await notes.createDeliveryNoteDraft(actor, rheinpixel.id, "2026-10-07");

    const gesucht = async (search: string) => zeilen(await list.listAllDeliveryNotes({ search, limit: 50, offset: 0 })).map((z) => z.slice(0, 3));
    expect(await gesucht("ls-2026-001")).toEqual([["LS-2026-001", "final", "Nordwerk Software GmbH"]]);
    expect(await gesucht("rheinpixel")).toEqual([
      [null, "draft", "Rheinpixel GmbH"],
      ["LS-2026-002", "final", "Rheinpixel GmbH"],
    ]);
    expect(await gesucht("AB-2026-001")).toEqual([["LS-2026-001", "final", "Nordwerk Software GmbH"]]);
    expect((await list.listAllDeliveryNotes({ search: "gibt-es-nicht", limit: 50, offset: 0 })).total).toBe(0);
  });

  it("findet einen Entwurf über die Nummer seiner Auftragsbestätigung", async () => {
    await bestaetigung("Nordwerk Software GmbH");
    const rheinpixel = await bestaetigung("Rheinpixel GmbH");
    await notes.createDeliveryNoteDraft(actor, rheinpixel.id, "2026-10-07");

    const seite = await list.listAllDeliveryNotes({ search: "ab-2026-002", limit: 50, offset: 0 });
    expect(zeilen(seite).map((z) => z.slice(0, 3))).toEqual([[null, "draft", "Rheinpixel GmbH"]]);
    expect(seite.total).toBe(1);
  });

  it("findet einen Korrekturentwurf über die Nummer, die er ersetzt, wie die Liste ihn nennt", async () => {
    const nordwerk = await bestaetigung("Nordwerk Software GmbH");
    const erster = await festgeschrieben(nordwerk.id, "2026-10-05");
    await festgeschrieben((await bestaetigung("Rheinpixel GmbH")).id, "2026-10-06");
    await changes.correctDeliveryNote(actor, erster, "2026-10-08");

    const seite = await list.listAllDeliveryNotes({ search: "LS-2026-001", limit: 50, offset: 0 });
    expect(zeilen(seite).map((z) => z.slice(0, 2))).toEqual([
      ["LS-2026-001", "draft"],
      ["LS-2026-001", "final"],
    ]);
    expect(seite.total).toBe(2);
  });

  it("filtert nach Lieferdatum und Stand; ein ersetzter Lieferschein steht nur unter Alle", async () => {
    const nordwerk = await bestaetigung("Nordwerk Software GmbH");
    const storniert = await festgeschrieben(nordwerk.id, "2026-10-05");
    await changes.cancelDeliveryNote(actor, storniert, "2026-10-07");
    const ersetzt = await festgeschrieben(nordwerk.id, "2026-12-31");
    const korrektur = await changes.correctDeliveryNote(actor, ersetzt, "2027-01-01");
    await notes.finalizeDeliveryNote(actor, korrektur.id);
    // Belegdatum und Lieferdatum in verschiedenen Quartalen: Es zählt das Lieferdatum, die Spalte der Liste
    const entwurf = await notes.createDeliveryNoteDraft(actor, nordwerk.id, "2026-12-30");
    await notes.updateDeliveryNoteDraft(actor, entwurf.id, {
      issueDate: "2026-12-30",
      deliveryDate: "2027-01-04",
      note: "",
      lines: [{ position: 1, quantity: 1_000 }],
    });

    const ids = async (filter: Omit<Parameters<typeof list.listAllDeliveryNotes>[0], "limit" | "offset">) => {
      const seite = await list.listAllDeliveryNotes({ ...filter, limit: 50, offset: 0 });
      expect(seite.total).toBe(seite.data.length);
      return seite.data.map((n) => n.id);
    };
    expect(await ids({ status: "entwurf" })).toEqual([entwurf.id]);
    expect(await ids({ status: "festgeschrieben" })).toEqual([korrektur.id]);
    expect(await ids({ status: "storniert" })).toEqual([storniert]);
    expect(await ids({})).toHaveLength(4);
    // Die Korrektur behält das Lieferdatum des ersetzten
    expect(await ids({ von: "2026-10-01", bis: "2026-12-31" })).toEqual([korrektur.id, ersetzt, storniert]);
    expect(await ids({ von: "2027-01-04" })).toEqual([entwurf.id]);
    expect(await ids({ von: "2026-10-05", bis: "2026-10-05", status: "storniert", search: "nordwerk" })).toEqual([storniert]);
    expect(await ids({ von: "2027-01-05", status: "entwurf" })).toEqual([]);
  });
});
