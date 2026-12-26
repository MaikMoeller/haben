import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/* Rechnungen mit künftigem Datum, angesehen am 10.07.2026; die Regeln ohne Datenbank prüft kundenstatus.test.ts */

describe.skipIf(!testDatabaseUrl)("Auswertungen › Kunden: Rechnungen mit künftigem Datum (Postgres)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/index.ts");
  let kunden: typeof import("./kunden.ts");
  let kundenExport: typeof import("./kunden-export.ts");
  let contactId: string;
  const actor = "kunden-kuenftig-test";
  const heute = "2026-07-10";
  const jahr2026 = { von: "2026-01-01", bis: "2026-12-31" };
  const q4 = { von: "2026-10-01", bis: "2026-12-31" };

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/index.ts");
    kunden = await import("./kunden.ts");
    kundenExport = await import("./kunden-export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries, bank_accounts, cash_entries cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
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

  /** Über 100,00 € netto; mit `ersetzt` eine Ersatzrechnung für dieselbe Leistung */
  const rechnung = async (issueDate: string, leistung: string | null = null, ersetzt?: string) => {
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: leistung,
      serviceTo: null,
      ...(ersetzt ? { replacesInvoiceId: ersetzt } : {}),
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: 100_00, taxRate: 1900 as const }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  };

  /** Umsatz, Zahl der Rechnungen, Status und letzte Rechnung der einzigen Zeile */
  const zeile = async (zeitraum = jahr2026) => {
    const { zeilen } = await kunden.kundenBericht(zeitraum, heute);
    expect(zeilen).toHaveLength(1);
    const { netto, anzahlRechnungen, status, letzteRechnung } = zeilen[0]!;
    return [netto, anzahlRechnungen, status, letzteRechnung];
  };

  it("die einzige Rechnung liegt in der Zukunft: Umsatz, neu und ihr Datum, in der CSV ebenso", async () => {
    await rechnung("2026-12-20");
    expect(await zeile()).toEqual([100_00, 1, "neu", "2026-12-20"]);
    expect(await zeile(q4)).toEqual([100_00, 1, "neu", "2026-12-20"]);
    const { csv } = await kundenExport.kundenDatei({ zeitraum: jahr2026, schwelle: 3 }, {}, heute);
    expect(csv.trimEnd().split("\r\n")[1]!.split(";").slice(-2)).toEqual(["Neu", "2026-12-20"]);
  }, 60_000);

  it("neben einer früheren Rechnung zählt die künftige zum Umsatz, aber noch nicht für den Status", async () => {
    await rechnung("2026-02-10");
    await rechnung("2026-12-20");
    expect(await zeile()).toEqual([200_00, 2, "neu", "2026-02-10"]);
    expect(await zeile(q4)).toEqual([100_00, 1, "aktiv", "2026-02-10"]);
  }, 60_000);

  it("eine vordatierte Rechnung, heute storniert: ohne Ersatz kein Datum, mit Ersatz der Tag der ursprünglichen", async () => {
    const vordatiert = await rechnung("2026-12-20", "2026-07-01");
    await invoices.cancelInvoice(actor, vordatiert.id, heute);
    expect(await zeile()).toEqual([0, 1, "aktiv", null]);
    await rechnung(heute, "2026-07-01", vordatiert.id);
    expect(await zeile()).toEqual([100_00, 2, "neu", "2026-12-20"]);
  }, 60_000);
});
