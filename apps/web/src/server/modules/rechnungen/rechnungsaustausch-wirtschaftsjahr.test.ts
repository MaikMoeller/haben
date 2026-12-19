import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

/*
 * Rechnungsaustausch im Wirtschaftsjahr (Refs #2880): Ob das Storno in einem abgeschlossenen Jahr liegt, entscheidet das
 * Wirtschaftsjahr seines Datums wie bei jedem Jahresabschluss. GmbH mit Beginn Oktober: Der 15.11.2026 gehört zum Jahr 2027.
 */
describe.skipIf(!testDatabaseUrl)("Rechnungsaustausch im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let contactId: string;
  const actor = "rechnungsaustausch-wirtschaftsjahr";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries, year_closings cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, kontenrahmen, versteuerung,
                                   rechtsform, wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '0421 1', '60/145/12345', 'HB',
              'DE89370400440532013000', 'SKR04', 'ist', 'gmbh', 10)`;
    const contacts = await import("../stammdaten/index.ts");
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "rechnung@nordwerk.example",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  });

  function input(issueDate: string, replacements: Partial<DraftInput> = {}): DraftInput {
    return {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
      ...replacements,
    };
  }

  /** Rechnung vom 05.10.2026, storniert am 15.11.2026, Ersatz vom 20.11.2026 als Entwurf: alles im Wirtschaftsjahr 2027 */
  async function stornierteRechnungMitErsatz() {
    const draft = await invoices.createDraft(actor, input("2026-10-05"));
    const source = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await invoices.cancelInvoice(actor, source.id, "2026-11-15");
    return invoices.createDraft(actor, input("2026-11-20", { replacesInvoiceId: source.id }));
  }

  it("lehnt den Ersatz ab, wenn das Wirtschaftsjahr des Stornos abgeschlossen ist", async () => {
    const ersatz = await stornierteRechnungMitErsatz();
    await sql`insert into year_closings (year) values (2027)`;
    await expect(invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand)).rejects.toThrow("Das Storno liegt im abgeschlossenen Jahr 2027");
  });

  it("lässt den Ersatz zu, wenn nur das Wirtschaftsjahr bis 30.09. des Kalenderjahres abgeschlossen ist", async () => {
    const ersatz = await stornierteRechnungMitErsatz();
    await sql`insert into year_closings (year) values (2026)`;
    expect(await invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand)).toMatchObject({ status: "final" });
  });
});
