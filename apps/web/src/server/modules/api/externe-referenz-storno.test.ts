import { setTimeout as pause } from "node:timers/promises";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Externe Referenz und Storno (#1315), Fälle aus dem TDD-Review: ein Storno, das zwischen der Suche nach der Referenz und der
 * Antwort festgeschrieben wird, und eine Bestätigung, die nach dem Storno ohne die Referenz neu berechnet ist.
 */
describe.skipIf(!testDatabaseUrl)("Externe Referenz und Storno an den drei Endpunkten (Postgres, #1315)", () => {
  let api: typeof import("./index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const reference = { externalSource: "etsy", externalId: "3141592653" };
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const lines = [{ description: "Messgerät", quantity: 3_000, unit: "Stk." as const, unitPrice: 50_000, taxRate: 1900 as const }];
  let token: string;
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    rechnungen = await import("../rechnungen/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    const mcp = await import("../mcp/index.ts");
    (await import("../mcp/server.ts")).resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, order_confirmations, order_confirmation_number_counters, quote_choices, quote_lines, quotes,
      quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    await mcp.setMcpEnabled(actor, true);
    const kunde = { kundennummer: "10001", name: "Händler GmbH", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    const { createContact } = await import("../stammdaten/index.ts");
    contactId = (await createContact(actor, { ...kunde, email: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
    token = (await mcp.createMcpToken({ name: "Shop", days: 30, scopes: ["rechnungen:entwuerfe"] }, new Date(), actor)).token;
  });

  async function post(path: string, body: object) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...reference }),
      }),
    );
    return { status: response.status, json: (await response.json()) as { id: string; listStatus: string; error?: { message: string } } };
  }

  async function confirmation() {
    const input = rechnungen.directConfirmationSchema.parse({ contactId, issueDate: "2026-10-02", lines });
    return (await rechnungen.createOrderConfirmation(actor, input, "2026-10-02", { id: crypto.randomUUID() })).confirmation.id;
  }
  async function quote() {
    const draft = { contactId, issueDate: "2026-10-01", validUntil: "2099-12-31", serviceFrom: null, serviceTo: null, note: "", lines };
    return (await rechnungen.finalizeQuote(actor, (await rechnungen.createQuoteDraft(actor, draft)).id)).id;
  }

  /** Wartet, bis so viele andere Verbindungen an einer Sperre hängen */
  async function untilBlocked(count = 1) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await pause(20)) {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      if (row!.n >= count) return;
    }
    throw new Error(`Weniger als ${count} Verbindungen warten auf eine Sperre`);
  }

  const ENDPOINTS = ["/rechnungen", "/angebote", "/auftragsbestaetigungen"];
  /** Pfad und Body eines Aufrufs, der über diesen Endpunkt eine Rechnung anlegt */
  const callFor = async (kind: string) => ({
    path: kind === "/rechnungen" ? kind : `${kind}/${kind === "/angebote" ? await quote() : await confirmation()}/rechnung`,
    body: kind === "/rechnungen" ? { contactId, issueDate: today, lines } : {},
  });

  /** Storno zu dieser Rechnung in der offenen Transaktion, festgeschrieben wie cancelInvoice */
  async function cancelIn(tx: postgres.TransactionSql, id: string) {
    const [storno] = await tx`insert into invoices (kind, corrects_id, reduction_rule, contact_id, issue_date, due_date, net, tax, gross, pdf)
      select 'storno', id, 'rueckgewaehr', contact_id, ${today}, ${today}, -net, -tax, -gross, ${Buffer.from("%PDF Test")} from invoices where id = ${id}
      returning id`;
    await tx`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
      select ${storno!.id}, position, description, quantity, unit, -unit_price, tax_rate, -net from invoice_lines where invoice_id = ${id}`;
    await tx`insert into invoice_taxes (invoice_id, rate, base, tax) select ${storno!.id}, rate, -base, -tax from invoice_taxes where invoice_id = ${id}`;
    await tx`update invoices set status = 'final', number = 'ST-1', locked_at = now() where id = ${storno!.id}`;
    // Das Storno gibt das Angebot in derselben Transaktion frei
    await tx`update quotes set invoice_id = null where invoice_id = ${id}`;
  }

  it.each(ENDPOINTS)(
    "%s: auch die zweite Rechnung lässt sich stornieren und durch eine dritte ersetzen",
    async (kind) => {
      const { path, body } = await callFor(kind);
      const ids: string[] = [];
      for (const _ of [1, 2, 3]) {
        const { status, json } = await post(path, body);
        expect(status, JSON.stringify(json.error)).toBe(201);
        ids.push(json.id);
        if (ids.length === 3) break;
        await rechnungen.finalizeInvoice(actor, json.id, kleinunternehmerStand);
        await rechnungen.cancelInvoice(actor, json.id, today);
      }
      const rows = await sql`select id, external_sequence as n from invoices where external_id = ${reference.externalId} order by external_sequence`;
      expect(rows.map((row) => [row.id, row.n])).toEqual(ids.map((id, n) => [id, n]));
    },
    30_000,
  );

  it.each(ENDPOINTS)(
    "%s: ist die gleichzeitig angelegte Rechnung beim Nachlesen schon storniert, beginnt der Aufruf von vorn statt mit 500",
    async (kind) => {
      const { path, body } = await callFor(kind);
      let answer: ReturnType<typeof post> | undefined;
      let other = "";
      await sql.begin(async (tx) => {
        const [row] = await tx`insert into invoices (external_source, external_id, contact_id, issue_date, due_date, net, tax, gross, pdf)
        values (${reference.externalSource}, ${reference.externalId}, ${contactId}, ${today}, ${today}, 10000, 1900, 11900, ${Buffer.from("%PDF Test")})
        returning id`;
        other = row!.id;
        await tx`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
        values (${other}, 1, 'Messgerät', 1000, 'Stk.', 10000, 1900, 10000)`;
        await tx`insert into invoice_taxes (invoice_id, rate, base, tax) values (${other}, 1900, 10000, 1900)`;
        await tx`update invoices set status = 'final', number = 'AN-1', locked_at = now() where id = ${other}`;
        // Die Anfrage sieht die Rechnung noch nicht und wartet mit ihrem Entwurf am eindeutigen Index
        answer = post(path, body);
        await untilBlocked();
        await cancelIn(tx, other);
      });
      const { status, json } = await answer!;
      expect([status, json.listStatus], JSON.stringify(json.error)).toEqual([201, "entwurf"]);
      expect(await sql`select id, external_sequence from invoices where external_id = ${reference.externalId} order by external_sequence`).toEqual([
        { id: other, external_sequence: 0 },
        { id: json.id, external_sequence: 1 },
      ]);
    },
    30_000,
  );

  it.each(ENDPOINTS)(
    "%s: ist der gleichzeitig angelegte Entwurf beim Nachlesen schon gelöscht, entsteht genau eine neue Rechnung",
    async (kind) => {
      const { path, body } = await callFor(kind);
      const audit = async () => (await sql`select count(*)::int as n from audit_log where table_name = 'invoices' and action = 'INSERT'`)[0]!.n;
      const before = await audit();
      let answer: ReturnType<typeof post> | undefined;
      let removal: Promise<unknown> | undefined;
      await sql.begin(async (tx) => {
        await tx`insert into invoices (external_source, external_id, contact_id, issue_date, due_date, net, tax, gross)
          values (${reference.externalSource}, ${reference.externalId}, ${contactId}, ${today}, ${today}, 0, 0, 0)`;
        answer = post(path, body);
        await untilBlocked();
        // Steht in der Schlange vor dem Nachlesen der Anfrage: erst ihr Treffer am Index, dann das Löschen, dann die Suche
        removal = sql.begin(async (other) => {
          await other`lock table invoices in access exclusive mode`;
          await other`delete from invoices where external_id = ${reference.externalId}`;
        });
        await untilBlocked(2);
      });
      await removal;
      const { status, json } = await answer!;
      expect([status, json.listStatus], JSON.stringify(json.error)).toEqual([201, "entwurf"]);
      expect(await sql`select id, external_sequence from invoices`).toEqual([{ id: json.id, external_sequence: 0 }]);
      expect((await audit()) - before).toBe(2);
      expect(await sql`select count(*)::int as n from invoice_lines`).toEqual([{ n: 1 }]);
    },
    30_000,
  );

  it.each(ENDPOINTS)(
    "%s: wird die Rechnung nach der Suche und vor der Antwort storniert, kommt nicht die stornierte mit 200",
    async (kind) => {
      const { path, body } = await callFor(kind);
      const first = (await post(path, body)).json.id;
      await rechnungen.finalizeInvoice(actor, first, kleinunternehmerStand);

      let answer: ReturnType<typeof post> | undefined;
      await sql.begin(async (tx) => {
        // Die Suche nach der Referenz liest nur invoices, die Antwort auch contacts: Dort wartet die Anfrage auf das Storno
        await tx`lock table contacts in access exclusive mode`;
        answer = post(path, body);
        await untilBlocked();
        await cancelIn(tx, first);
      });
      const { status, json } = await answer!;
      expect([status, json.listStatus], JSON.stringify(json.error)).toEqual([201, "entwurf"]);
      expect(json.id).not.toBe(first);
    },
    30_000,
  );

  it("ist die Bestätigung nach dem Storno ohne die Referenz neu berechnet, kommt 409 statt der stornierten Rechnung", async () => {
    const id = await confirmation();
    const first = (await post(`/auftragsbestaetigungen/${id}/rechnung`, {})).json.id;
    await rechnungen.finalizeInvoice(actor, first, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, first, today);
    await rechnungen.confirmationToInvoice(actor, id, today);
    const response = await post(`/auftragsbestaetigungen/${id}/rechnung`, {});
    expect(response.status).toBe(409);
    expect(response.json.error!.message).toContain("schon berechnet");
  }, 30_000);
});

describe("Aufruf von vorn, wenn die Rechnung zur Referenz inzwischen storniert ist (#1315)", () => {
  const request = {} as import("./http.ts").ApiRequest;

  it("gibt nach drei Versuchen auf und sagt es, statt endlos zu wiederholen", async () => {
    const { repeatWhenCancelled } = await import("./reference-answer.ts");
    const attempt = vi.fn(async () => null);
    expect(await repeatWhenCancelled(attempt)(request)).toMatchObject({
      status: 422,
      body: { error: { code: "unprocessable", message: expect.stringMatching(/storniert.*Nichts angelegt.*noch einmal/) } },
    });
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("nimmt die erste Antwort und wiederholt danach nicht mehr", async () => {
    const { repeatWhenCancelled } = await import("./reference-answer.ts");
    const attempt = vi.fn(async () => (attempt.mock.calls.length < 2 ? null : { status: 201 }));
    expect(await repeatWhenCancelled(attempt)(request)).toEqual({ status: 201 });
    expect(attempt).toHaveBeenCalledTimes(2);
  });
});

describe("Ein Fehler, der nicht vom Index der externen Referenz kommt (#1315)", () => {
  it.each([
    ["ein anderer eindeutiger Index", Object.assign(new Error("doppelt"), { cause: { code: "23505", constraint_name: "invoices_number_unique" } })],
    ["ein anderer Fehler am selben Namen", Object.assign(new Error("Prüfung"), { cause: { code: "23514", constraint_name: "invoices_external_ref" } })],
    ["ein Fehler ohne Ursache", new Error("kaputt")],
  ])("%s wird weitergegeben und nicht wiederholt", async (_, error) => {
    const { repeatWhenCancelled } = await import("./reference-answer.ts");
    const attempt = vi.fn(async () => {
      throw error;
    });
    await expect(repeatWhenCancelled(attempt)({} as import("./http.ts").ApiRequest)).rejects.toBe(error);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
