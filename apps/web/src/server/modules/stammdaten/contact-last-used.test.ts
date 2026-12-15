import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Kontakte: zuletzt verwendet für die Auswahl (Postgres)", () => {
  let sql: postgres.Sql;
  let contacts: typeof import("./contact-choices.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    contacts = await import("./contact-choices.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate invoices, quotes, documents, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  });

  /** Daten von außen als Akteur „test“ für die Audit-Trigger */
  const asTestActor = (work: (tx: postgres.TransactionSql) => Promise<unknown>) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      await work(tx);
    });

  async function contact(name: string, roles: { kunde?: boolean; lieferant?: boolean } = { kunde: true }): Promise<string> {
    const [row] = await sql<{ id: string }[]>`
      insert into contacts (name, is_customer, is_supplier) values (${name}, ${roles.kunde ?? false}, ${roles.lieferant ?? false}) returning id`;
    return row!.id;
  }

  it("nimmt bei Kunden die neueste Rechnung oder das neueste Angebot, bei Lieferanten den zuletzt geänderten Beleg", async () => {
    const nordwerkId = await contact("Nordwerk");
    const alpenblickId = await contact("Alpenblick");
    const unusedId = await contact("Ohne Rechnung");
    const hetznerId = await contact("Hetzner", { lieferant: true });
    await asTestActor(async (tx) => {
      await tx`insert into invoices (contact_id, issue_date, due_date, created_at) values
        (${nordwerkId}, '2026-01-10', '2026-01-24', '2026-01-10T09:00:00Z'),
        (${nordwerkId}, '2026-03-01', '2026-03-15', '2026-03-01T12:30:00Z'),
        (${alpenblickId}, '2026-02-01', '2026-02-15', '2026-02-01T08:00:00Z')`;
      // Das Angebot ist neuer als die Rechnung: Es zählt
      await tx`insert into quotes (contact_id, issue_date, valid_until, created_at) values (${alpenblickId}, '2026-04-01', '2026-05-01', '2026-04-01T07:15:00Z')`;
      await tx`insert into documents (sha256, filename, mime_type, size, supplier_contact_id, updated_at)
        values (${"a".repeat(64)}, 'hetzner.pdf', 'application/pdf', 100, ${hetznerId}, '2026-02-20T10:00:00Z')`;
    });

    const customers = await contacts.contactsLastUsed("kunde");
    expect(Object.fromEntries(customers)).toEqual({ [nordwerkId]: "2026-03-01T12:30:00.000Z", [alpenblickId]: "2026-04-01T07:15:00.000Z" });
    expect(customers.has(unusedId)).toBe(false);
    expect(Object.fromEntries(await contacts.contactsLastUsed("lieferant"))).toEqual({ [hetznerId]: "2026-02-20T10:00:00.000Z" });
  });

  it("gibt den Zeitpunkt mit der Auswahl heraus, null ohne Verwendung", async () => {
    const nordwerkId = await contact("Nordwerk");
    await contact("Rheinpixel");
    await asTestActor(
      (tx) =>
        tx`insert into invoices (contact_id, issue_date, due_date, created_at) values (${nordwerkId}, '2026-01-10', '2026-01-24', '2026-01-10T09:00:00Z')`,
    );
    expect((await contacts.listContactChoices("kunde")).map((c) => [c.name, c.lastUsed])).toEqual([
      ["Nordwerk", "2026-01-10T09:00:00.000Z"],
      ["Rheinpixel", null],
    ]);
  });

  it("nennt im freien Lieferschein Land und Lieferanschriften auch bei einem Kontakt, der kein Kunde (mehr) ist (#390, #913)", async () => {
    const lager = [{ name: "Lager Wien", strasse: "Gasse 1", plz: "1010", ort: "Wien", land: "AT", vorgabe: true }];
    const [row] = await sql<{ id: string }[]>`
      insert into contacts (name, land, is_customer, is_supplier, lieferanschriften)
      values ('Wiener Werkstatt', 'AT', false, true, ${JSON.stringify(lager)}::jsonb) returning id`;
    const choices = await contacts.listCustomerChoicesWithDelivery();
    expect(choices.find((c) => c.id === row!.id)).toMatchObject({ isCustomer: false, land: "AT", lieferanschriften: lager });
  });
});
