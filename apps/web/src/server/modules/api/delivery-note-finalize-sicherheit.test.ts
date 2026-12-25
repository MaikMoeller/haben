import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Angriffe auf das Recht lieferscheine:festschreiben (#3646): Storno im falschen Moment, fremde Rechte und Belege */
describe.skipIf(!testDatabaseUrl)("Lieferschein festschreiben über die REST-API: Sicherheit (Postgres, #3646)", () => {
  const actor = "lieferschein-sicherheit-test";
  type Scope = import("../mcp/index.ts").TokenScope;
  let sql: postgres.Sql;
  let contactId: string;
  let writer: string;
  let api: typeof import("./index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let mcp: typeof import("../mcp/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    api = await import("./index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    mcp = await import("../mcp/index.ts");
    const { createContact } = await import("../stammdaten/index.ts");
    const { CONTACT_DEFAULTS } = await import("./contacts-schemas.ts");
    await sql`insert into "user"(id, name, email, role) values (${actor}, 'Testkonto', 'konto@example.test', 'inhaber')`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, bank)
      values (1, 'Lieferung Alpha', 'Prüfweg 1', '00001', 'Testort', 'firma@example.test', '123/456/78901', 'BY',
              'DE36000000000000000000', 'TESTDE00XXX', 'Testbank')`;
    contactId = (await createContact(actor, { ...CONTACT_DEFAULTS, name: "Lieferung Beta", strasse: "Prüfweg 2", plz: "00002", ort: "Testort" })).id;
    await mcp.setMcpEnabled(actor, true);
    writer = await token(["lieferscheine:entwuerfe"]);
  }, 30_000);

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate delivery_notes, delivery_note_drafts, order_confirmations, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, order_confirmation_number_counters, delivery_note_number_counters cascade`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function token(scopes: Scope[], finalizeSource?: string) {
    return (await mcp.createMcpToken({ name: scopes.join().slice(0, 80), days: 30, scopes, finalizeSource }, new Date(), actor)).token;
  }

  function call(route: string, body: unknown, bearer = writer) {
    return api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${route}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  async function rechnungsentwurf(externalId: string) {
    const input = {
      contactId,
      issueDate: "2026-10-02",
      serviceFrom: "2026-10-02",
      serviceTo: "2026-10-04",
      paymentTermDays: 14,
      format: "zugferd" as const,
      note: "",
      lines: [{ description: "Bausatz Alpha", quantity: 2_000, unit: "Stk.", unitPrice: 2500, taxRate: 1900 as const }],
    };
    return (await rechnungen.createDraftForReference(actor, input, { externalSource: "wawi", externalId })).invoice;
  }

  /** Festgeschriebene Rechnung und Lieferschein-Entwurf dazu, beide aus der Quelle wawi */
  async function entwurf() {
    const { id } = await rechnungsentwurf("bestellung-1");
    const rechnung = await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    const response = await call("/lieferscheine", { invoiceId: rechnung.id, externalSource: "wawi", externalId: "paket-1" });
    expect(response.status).toBe(201);
    return { rechnung, id: (await response.json()).id as string };
  }

  const festschreiben = (id: string, bearer: string) => call(`/lieferscheine/${id}/festschreiben`, {}, bearer);
  const anzahl = async () => (await sql`select count(*)::int as n from delivery_notes`)[0]!.n;

  const wartende = (n: number) =>
    vi.waitFor(async () => {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      expect(row!.n).toBe(n);
    }, 5_000);

  async function abgelehntWegenStorno(response: Response) {
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toMatch(/storniert/);
    expect(await anzahl()).toBe(0);
  }

  it("schreibt nichts fest, wenn die Rechnung storniert wird, während der Aufruf auf die Sperre wartet", async () => {
    const { rechnung, id } = await entwurf();
    const bearer = await token(["lieferscheine:festschreiben"], "wawi");
    let aufruf!: Promise<Response>;
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('haben.lieferscheine'))`;
      aufruf = festschreiben(id, bearer);
      await wartende(1);
      await rechnungen.cancelInvoice(actor, rechnung.id, "2026-10-06");
    });
    await abgelehntWegenStorno(await aufruf);
  }, 15_000);

  it("schreibt nichts fest, wenn das Storno der Rechnung schon läuft, aber noch nicht abgeschlossen ist", async () => {
    const { rechnung, id } = await entwurf();
    const bearer = await token(["lieferscheine:festschreiben"], "wawi");
    let storno!: Promise<unknown>;
    let aufruf!: Promise<Response>;
    await sql.begin(async (tx) => {
      // Das Storno hält die Rechnung und wartet auf den Zähler
      await tx`select * from invoice_number_counters for update`;
      storno = rechnungen.cancelInvoice(actor, rechnung.id, "2026-10-06");
      await wartende(1);
      aufruf = festschreiben(id, bearer);
      await wartende(2);
    });
    await storno;
    await abgelehntWegenStorno(await aufruf);
  }, 15_000);

  it("die Rechte je Quelle öffnen einander nicht, trotz derselben Quelle", async () => {
    const { id } = await entwurf();
    const offen = await rechnungsentwurf("bestellung-2");
    const nurLieferscheine = await token(["lieferscheine:festschreiben"], "wawi");
    for (const route of [`/rechnungen/${offen.id}/festschreiben`, `/rechnungen/${offen.id}/mahnungen`]) {
      expect((await call(route, {}, nurLieferscheine)).status).toBe(403);
    }
    for (const scopes of [["rechnungen:festschreiben", "rechnungen:mahnen"], ["haben:lesen"]] satisfies Scope[][]) {
      expect((await festschreiben(id, await token(scopes, "wawi"))).status).toBe(403);
    }
    expect((await sql`select status from invoices where id = ${offen.id}`)[0]!.status).toBe("draft");
    expect(await anzahl()).toBe(0);
  });

  it("ein Lieferschein zur Auftragsbestätigung bleibt in Haben, auch aus der Quelle des Tokens", async () => {
    const { id: bestaetigung } = await auftragsbestaetigung();
    const response = await call("/lieferscheine", { orderConfirmationId: bestaetigung, externalSource: "wawi", externalId: "paket-ab" });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect((await festschreiben(id, await token(["lieferscheine:festschreiben"], "wawi"))).status).toBe(422);
    expect(await anzahl()).toBe(0);
  });

  async function auftragsbestaetigung() {
    const response = await call(
      "/auftragsbestaetigungen",
      {
        contactId,
        issueDate: "2026-10-02",
        externalSource: "wawi",
        externalId: "auftrag-1",
        lines: [{ description: "Bausatz Alpha", quantity: 2_000, unit: "Stk.", unitPrice: 2500, taxRate: 1900 }],
      },
      await token(["auftragsbestaetigungen:anlegen"]),
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(201);
    return body as { id: string };
  }
});
