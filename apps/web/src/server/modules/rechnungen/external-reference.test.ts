import { setTimeout as pause } from "node:timers/promises";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Folgekennung zur externen Referenz (#1315): Nach einem Storno trägt eine neue Rechnung dieselbe Referenz mit dem
 * nächsten Zähler. Ob zwei gleichzeitige Anfragen das schaffen, entscheidet der eindeutige Index; hier mit einer
 * offen gehaltenen Transaktion, damit die zweite sicher auf ihn trifft und nicht schon an der Abfrage davor endet.
 */
describe.skipIf(!testDatabaseUrl)("Folgekennung zur externen Referenz (Postgres, #1315)", () => {
  let rechnungen: typeof import("./index.ts");
  let drafts: typeof import("./invoice-drafts.ts");
  let actors: typeof import("../../db/actor.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const reference = { externalSource: "etsy", externalId: "3141592653" };
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    drafts = await import("./invoice-drafts.ts");
    actors = await import("../../db/actor.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "10001",
        name: "Testkundin",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  });

  const input = () =>
    rechnungen.draftSchema.parse({
      contactId,
      issueDate: "2026-09-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Bestellung", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
    });

  async function cancelledInvoice() {
    const { invoice } = await rechnungen.createDraftForReference(actor, input(), reference);
    const final = await rechnungen.finalizeInvoice(actor, invoice.id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, invoice.id, "2026-09-06");
    return final;
  }
  const sequences = async () =>
    (await sql`select id, external_sequence from invoices where external_id is not null order by external_sequence`).map((row) => [
      row.id,
      row.external_sequence,
    ]);

  /** Wartet, bis eine andere Verbindung an einer Sperre hängt */
  async function untilBlocked() {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await pause(20)) {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      if (row!.n > 0) return;
    }
    throw new Error("Keine Anfrage wartet auf die Sperre");
  }

  /** Legt die Folgerechnung an und startet vor dem Commit eine zweite Anfrage; `commit` false rollt die erste zurück */
  async function race(commit: boolean) {
    let second: ReturnType<typeof rechnungen.createDraftForReference> | undefined;
    const first = await actors
      .withActor(actor, async (tx) => {
        const invoice = await drafts.insertDraft(tx, input(), reference);
        second = rechnungen.createDraftForReference(actor, input(), reference);
        await untilBlocked();
        if (!commit) throw new Error("zurückgerollt");
        return invoice;
      })
      .catch((error) => {
        if (commit) throw error;
        return null;
      });
    return { first, second: await second! };
  }

  it("der eindeutige Index lässt von zwei gleichzeitigen Folgerechnungen eine zu, die zweite Anfrage bekommt sie", async () => {
    const cancelled = await cancelledInvoice();
    const { first, second } = await race(true);
    expect(second).toMatchObject({ created: false, invoice: { id: first!.id } });
    expect(await sequences()).toEqual([
      [cancelled.id, 0],
      [first!.id, 1],
    ]);
  });

  it("rollt die erste Anfrage zurück, legt die wartende die Folgerechnung an", async () => {
    const cancelled = await cancelledInvoice();
    const { second } = await race(false);
    expect(second.created).toBe(true);
    expect(await sequences()).toEqual([
      [cancelled.id, 0],
      [second.invoice.id, 1],
    ]);
  });

  it("ohne Storno trägt auch ein Weg an der Abfrage vorbei die Referenz nicht zweimal", async () => {
    await rechnungen.createDraftForReference(actor, input(), reference);
    await expect(actors.withActor(actor, (tx) => drafts.insertDraft(tx, input(), reference))).rejects.toMatchObject({
      cause: { constraint_name: "invoices_external_ref" },
    });
  });

  it("Rechnungen ohne Referenz haben keinen Zähler, ein Storno trägt keine Referenz", async () => {
    await rechnungen.createDraft(actor, input());
    await rechnungen.createDraft(actor, input());
    await cancelledInvoice();
    expect(await sql`select kind, external_id, external_sequence from invoices where external_id is null order by kind`).toEqual([
      { kind: "rechnung", external_id: null, external_sequence: 0 },
      { kind: "rechnung", external_id: null, external_sequence: 0 },
      { kind: "storno", external_id: null, external_sequence: 0 },
    ]);
  });
});
