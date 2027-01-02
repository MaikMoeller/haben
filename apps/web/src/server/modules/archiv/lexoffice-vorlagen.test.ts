import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Form nach developers.lexware.io (Recurring Templates Endpoint); Namen und Beträge erfunden
const TEMPLATE = JSON.parse(
  readFileSync(new URL("../../../../../../packages/import/test-fixtures/lexoffice/recurring-template.json", import.meta.url), "utf8"),
);
const variant = (id: string, over: Record<string, unknown>, settings: Record<string, unknown> = {}) => ({
  ...TEMPLATE,
  id,
  ...over,
  recurringTemplateSettings: { ...TEMPLATE.recurringTemplateSettings, ...settings },
});
const TEMPLATES = [
  TEMPLATE,
  variant("ohne-kunde", { title: "Hosting", address: { contactId: "unbekannt", name: "Neu AG" } }),
  variant("rabatt", { title: "Rabattabo", totalPrice: { currency: "EUR", totalDiscountPercentage: 5 } }),
  variant("beendet", { title: "Altvertrag" }, { executionStatus: "ENDED", nextExecutionDate: null }),
];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Lage {
  /** HTTP-Status der Liste, etwa 403 für einen Schlüssel ohne Recht an Serienvorlagen */
  liste?: number;
  vorlagen?: Record<string, unknown>[];
}

describe.skipIf(!testDatabaseUrl)("Serienvorlagen aus Lexware Office (Postgres)", () => {
  let sql: postgres.Sql;
  let vorlagen: typeof import("./lexoffice-vorlagen.ts");
  let importPkg: typeof import("@haben/import");
  let importId: string;
  const actor = "test-user";

  const run = async ({ liste = 200, vorlagen: templates = TEMPLATES }: Lage = {}) => {
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/v1/, "");
      calls.push(path);
      if (path !== "/recurring-templates") {
        const found = templates.find((t) => path === `/recurring-templates/${String(t.id)}`);
        return found ? json(found) : json({ message: "Not Found" }, 404);
      }
      if (liste !== 200) return json({ message: "Forbidden" }, liste);
      // Die Liste nennt keine Positionen
      const content = templates.map(({ id, title, address, recurringTemplateSettings }) => ({ id, title, address, recurringTemplateSettings }));
      return json({ content, last: true, totalPages: 1 });
    }) as typeof fetch;
    const client = new importPkg.LexofficeClient({ apiKey: "schluessel", fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} });
    const progress = { failed: [] } as unknown as LexofficeImportProgress;
    await vorlagen.importLexofficeRecurring(actor, importId, client, progress, new AbortController().signal);
    return { progress, calls };
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    vorlagen = await import("./lexoffice-vorlagen.ts");
    importPkg = await import("@haben/import");
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
      'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03', 21)`;
    await sql`select set_config('haben.actor', 'test', false)`;
    await sql`insert into contacts (name, is_customer, lexoffice_id) values ('Musterbau GmbH', true, ${TEMPLATE.address.contactId})`;
    const [row] = await sql`insert into lexoffice_imports (source, status, progress) values ('lexoffice', 'fertig', '{}') returning id`;
    importId = row!.id as string;
  }, 60_000);

  beforeEach(async () => {
    await sql`delete from lexoffice_recurring_templates`;
    await sql`delete from recurring_invoices`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("legt die Vorlage pausiert mit Kunde, Positionen, Intervall und Termin an und nennt, was nicht geht", async () => {
    const { progress } = await run();
    expect(progress.lexofficeRecurring).toEqual({ imported: 1, known: 0, ended: 1 });
    expect(progress.failed).toEqual([
      {
        lexofficeId: "lexoffice/serienvorlage/ohne-kunde",
        number: "Hosting, Neu AG",
        message: expect.stringContaining("Kunde der Vorlage ist nicht übernommen"),
      },
      { lexofficeId: "lexoffice/serienvorlage/rabatt", number: "Rabattabo, Musterbau GmbH", message: expect.stringContaining("Rabatt") },
    ]);
    const rows =
      await sql`select r.name, r.active, r.mode, r.send_by_mail, r.recurrence, r.next_date::text as next_date, r.payment_term_days, r.lines, c.name as kunde
      from recurring_invoices r join contacts c on c.id = r.contact_id`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Wartungsvertrag",
      active: false,
      mode: "entwurf",
      send_by_mail: false,
      recurrence: "P1M",
      next_date: "2030-03-15",
      payment_term_days: 10,
      kunde: "Musterbau GmbH",
      lines: [{ description: "Wartung", quantity: 1500, unitPrice: 10_000, taxRate: 1900, textAfter: "Hinweis\nAnfahrt inklusive." }],
    });
  });

  it("legt beim zweiten Lauf nichts doppelt an und fragt nicht erneut, auch nicht nach dem Löschen in Haben", async () => {
    await run({ vorlagen: [TEMPLATE] });
    await sql`delete from recurring_invoices`;
    const { progress, calls } = await run({ vorlagen: [TEMPLATE] });
    expect(progress.lexofficeRecurring).toEqual({ imported: 0, known: 1, ended: 0 });
    expect(calls).toEqual(["/recurring-templates"]);
    expect(await sql`select count(*)::int as n from recurring_invoices`).toEqual([{ n: 0 }]);
  });

  it("ohne Zahlungsziel in Lexware Office gilt das der Firma", async () => {
    await run({ vorlagen: [variant("ohne-ziel", { paymentConditions: null })] });
    expect(await sql`select payment_term_days from recurring_invoices`).toEqual([{ payment_term_days: 21 }]);
  });

  it.each([0, 45])("ohne Zahlungsziel in Lexware Office gilt vor der Firma das des Kunden (%i Tage), sonst das aus Lexware Office (#2585)", async (tage) => {
    await sql`update contacts set payment_term_days = ${tage}`;
    await run({ vorlagen: [variant("ohne-ziel", { title: "Ohne Ziel", paymentConditions: null }), TEMPLATE] });
    await sql`update contacts set payment_term_days = null`;
    expect(await sql`select name, payment_term_days from recurring_invoices order by name`).toEqual([
      { name: "Ohne Ziel", payment_term_days: tage },
      { name: "Wartungsvertrag", payment_term_days: 10 },
    ]);
  });

  it("nennt die Herkunft mit den Hinweisen und schreibt beides ins Audit-Log", async () => {
    await run({ vorlagen: [variant("mit-versand", {}, { finalize: true })] });
    const [row] = await sql`select id from recurring_invoices`;
    expect(await vorlagen.lexofficeRecurringOrigin(row!.id as string)).toEqual({ hints: [expect.stringContaining("E-Mail")] });
    expect(await vorlagen.lexofficeRecurringOrigin(importId)).toBeNull();
    const [audit] = await sql`select count(*)::int as n from audit_log where table_name = 'lexoffice_recurring_templates' and action = 'INSERT'`;
    expect(audit!.n).toBeGreaterThan(0);
  });

  it("speichert auch Texte mit Nullbyte", async () => {
    const { progress } = await run({ vorlagen: [variant("nullbyte", { title: "War\u0000tung" })] });
    expect(progress.failed).toEqual([]);
    expect(await sql`select name from recurring_invoices`).toEqual([{ name: "Wartung" }]);
  });

  it("403 ist ein offener Punkt und hält den Lauf nicht auf, 401 beendet ihn", async () => {
    const { progress } = await run({ liste: 403 });
    expect(progress.failed).toEqual([
      { lexofficeId: "lexoffice/serienvorlagen", number: "Serienvorlagen", message: expect.stringContaining("neuen Schlüssel") },
    ]);
    await expect(run({ liste: 401 })).rejects.toThrow();
  });

  describe("Sicherung aus der Web-Oberfläche", () => {
    const runBackup = async () => {
      const source = importPkg.webExportSource({
        createdAt: "",
        contacts: [],
        articles: [],
        articlesProblem: null,
        entries: new Map(),
        entryDates: new Map(),
        files: new Map(),
        failures: new Map(),
      });
      const progress = { failed: [] } as unknown as LexofficeImportProgress;
      await vorlagen.importLexofficeRecurring(actor, importId, source, progress, new AbortController().signal);
      return progress;
    };

    it("liest keine Serienvorlagen; Haben merkt die Lücke", async () => {
      expect(await runBackup()).toEqual({ failed: [], lexofficeRecurring: { imported: 0, known: 0, ended: 0, unavailable: true } });
    });

    it("rät nicht zum Neuanlegen, wenn die Vorlagen schon über die API kamen", async () => {
      await run({ vorlagen: [TEMPLATE] });
      expect(await runBackup()).toEqual({ failed: [], lexofficeRecurring: { imported: 0, known: 0, ended: 0 } });
    });
  });
});
