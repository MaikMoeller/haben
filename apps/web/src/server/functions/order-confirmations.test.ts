import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (fn: unknown) => fn };
    return kette;
  },
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));

/** Die Modultests übergeben `nurGeliefertes` selbst; hier wählt der Server es nach den ausgeblendeten Bereichen */
describe.skipIf(!testDatabaseUrl)("Zu berechnen nach Einstellungen › Bereiche (Postgres)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate order_confirmations, contact_versions, contacts, company, einrichtung, order_confirmation_number_counters cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const { createContact } = await import("../modules/stammdaten/contacts.ts");
    const { createOrderConfirmation, directConfirmationSchema } = await import("../modules/rechnungen/order-confirmations.ts");
    const k = await createContact("t", {
      kundennummer: "",
      name: "Kunde",
      strasse: "Weg 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const lines = [{ description: "Gerät", quantity: 4_000, unit: "Stk.", unitPrice: 12_000, taxRate: 1900 }];
    await createOrderConfirmation("t", directConfirmationSchema.parse({ contactId: k.id, issueDate: "2026-10-02", lines }), "2026-10-05", {
      id: crypto.randomUUID(),
    });
  });
  const treffer = async () => {
    const { getOrderConfirmations } = await import("./order-confirmations.ts");
    return (await (getOrderConfirmations as never as (a: object) => Promise<{ total: number }>)({ data: { status: "berechnen" } })).total;
  };

  it("mit Lieferscheinen zählt nur Geliefertes", async () => {
    expect(await treffer()).toBe(0);
  });
  it("ohne Lieferscheine zählt das Bestätigte", async () => {
    await sql`insert into einrichtung (id, ausgeblendete_bereiche) values (1, '["/lieferscheine"]')`;
    expect(await treffer()).toBe(1);
  });
  it("auch mit der Auswahl aus einem Stand vor v0.19.0", async () => {
    await sql`insert into einrichtung (id, ausgeblendete_bereiche) values (1, '["angebote"]')`;
    // Damals stand die Id der Frage in der Datenbank statt der Pfade
    expect(await treffer()).toBe(1);
  });
});
