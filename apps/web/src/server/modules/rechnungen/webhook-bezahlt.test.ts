import type postgres from "postgres";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

// Welche Rechnungen der Abgleich für rechnung.bezahlt auswertet
const ausgewertet = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("./invoices.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./invoices.ts")>();
  return {
    ...original,
    withListStatus: (...args: Parameters<typeof original.withListStatus>) => {
      ausgewertet.ids.push(...args[0].map((r) => r.id));
      return original.withListStatus(...args);
    },
  };
});

describe.skipIf(!testDatabaseUrl)("Abgleich für rechnung.bezahlt (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    rechnungen = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    await leeren(
      sql,
    )`truncate webhook_bezahlt, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, bank, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'SKR03')`;
  }, 30_000);

  it("wertet eine stornierte Rechnung nicht in jedem Takt neu aus: sie wird nie bezahlt", async () => {
    const kontakt = await stammdaten.createContact(actor, {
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
    });
    const draft = await rechnungen.createDraft(actor, {
      ...(await rechnungen.newDraftDefaults("2026-09-01")),
      contactId: kontakt.id,
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    const rechnung = await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, rechnung.id, today);

    ausgewertet.ids.length = 0;
    expect(await rechnungen.bezahltMelden()).toBe(0);
    expect(ausgewertet.ids).not.toContain(rechnung.id);
  }, 30_000);
});
