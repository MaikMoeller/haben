import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { fetchFn, id, json, KEY, kontoLeeren, listItem, type Obj, open, PAID, paid, sales, state, webEntry, webItem, webZip } from "./test-lexware-konto.ts";

// Zusammenspiel Serienvorlagen (#4518) mit Nachziehen (#4516), Kontaktdaten (#4517) und Wiederholung (#4520), über startImport
const T = JSON.parse(readFileSync(new URL("../../../../../../packages/import/test-fixtures/lexoffice/recurring-template.json", import.meta.url), "utf8"));
const KUNDE = T.address.contactId as string;

/** Antwort 200, deren Inhalt mittendrin abbricht */
const halb = () =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"id":'));
        c.error(new TypeError("terminated"));
      },
    }),
    { headers: { "content-type": "application/json" } },
  );

describe.skipIf(!testDatabaseUrl)("Serienvorlagen im ganzen Lauf (Postgres)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let lex: typeof import("./lexoffice.ts");
  let vorlagen: Obj[] = [];
  let detail: (vid: string) => Response | undefined = () => undefined;
  let calls: string[] = [];

  const api = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/^\/v1/, "");
    calls.push(path);
    if (path === "/recurring-templates") return json({ content: vorlagen, last: true, totalPages: 1 });
    if (path.startsWith("/recurring-templates/")) {
      const vid = path.split("/").at(-1)!;
      return detail(vid) ?? json(vorlagen.find((v) => v.id === vid));
    }
    return fetchFn(input, init);
  }) as typeof fetch;
  const run = async () => {
    calls = [];
    await lex.startImport("test", { wait: true });
    return (await lex.latestImport())!;
  };
  const anzahl = async () => (await sql`select count(*)::int as n from recurring_invoices`)[0]!.n;

  beforeAll(async () => {
    kontoLeeren();
    sql = await setupTestDb();
    lex = await import("./lexoffice.ts");
    const pkg = await import("@haben/import");
    await sql`select set_config('haben.actor', 'test', false)`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
      'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
    lex.setLexofficeClientFactory((o) => new pkg.LexofficeClient({ ...o, fetch: api, minIntervalMs: 0, maxRetries: 2, sleep: async () => {} }));
    await lex.saveApiKey("test", KEY);
    state.contacts = [
      {
        id: KUNDE,
        version: 1,
        roles: { customer: { number: 10001 } },
        company: { name: "Musterbau GmbH", contactPersons: [{ lastName: "Muster", primary: true, emailAddress: "a@example.com" }] },
        emailAddresses: { business: ["b@example.com", "c@example.com"] },
      },
    ];
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("erster Lauf: neuer Kontakt mit Angaben und die Vorlage dazu; die abgebrochene Antwort wird wiederholt", async () => {
    vorlagen = [T];
    state.list = [listItem(1, "invoice", "open", { openAmount: 1190 })];
    state.docs.set(id(1), sales(1));
    state.payments.set(id(1), open(1190));
    let n = 0;
    detail = () => (n++ === 0 ? halb() : undefined);
    const lauf = await run();
    expect(lauf).toMatchObject({
      status: "fertig",
      progress: { phase: "fertig", imported: 1, contacts: 1, lexofficeRecurring: { imported: 1, known: 0, ended: 0 } },
    });
    expect(n).toBe(2);
    expect(lauf.progress.failed.filter((f) => f.lexofficeId.includes("serienvorlage"))).toEqual([]);
    expect(await sql`select r.active, r.send_by_mail, c.name from recurring_invoices r join contacts c on c.id = r.contact_id`).toEqual([
      { active: false, send_by_mail: false, name: "Musterbau GmbH" },
    ]);
  });

  it("weiterer Lauf: zieht die Zahlung nach, lässt die in Haben geänderte Vorlage stehen und holt nur die neue", async () => {
    detail = () => undefined;
    await sql`update recurring_invoices set active = true, name = 'In Haben geändert'`;
    vorlagen = [
      { ...T, title: "In Lexware geändert" },
      { ...T, id: "neu", title: "Neu" },
    ];
    state.list = [listItem(1, "invoice", "paid", PAID)];
    state.payments.set(id(1), paid(1190, "2025-04-01"));
    const lauf = await run();
    expect(lauf).toMatchObject({ status: "fertig", progress: { imported: 0, nachgezogen: 1, lexofficeRecurring: { imported: 1, known: 1, ended: 0 } } });
    expect(calls.filter((c) => c.startsWith("/recurring-templates/"))).toEqual(["/recurring-templates/neu"]);
    expect(await sql`select name, active from recurring_invoices order by name`).toEqual([
      { name: "In Haben geändert", active: true },
      { name: "Neu", active: false },
    ]);
  });

  it("dauerhaft abgebrochene Antwort ist ein offener Punkt je Vorlage, der nächste Lauf holt sie nach", async () => {
    vorlagen = [T, { ...T, id: "kaputt" }, { ...T, id: "danach" }];
    detail = (vid) => (vid === "kaputt" ? halb() : undefined);
    const lauf = await run();
    expect(lauf.status).toBe("fertig");
    expect(lauf.progress.failed.filter((f) => f.lexofficeId.includes("serienvorlage")).map((f) => f.lexofficeId)).toEqual(["lexoffice/serienvorlage/kaputt"]);
    expect(lauf.progress.lexofficeRecurring).toEqual({ imported: 1, known: 1, ended: 0 });
    detail = () => undefined;
    expect((await run()).progress.lexofficeRecurring).toEqual({ imported: 1, known: 2, ended: 0 });
  });

  it("Abbruch während der Vorlagen: Lauf abgebrochen, nachgezogene Belege bleiben, der nächste setzt fort", async () => {
    const vorher = await anzahl();
    vorlagen = [
      { ...T, id: "x1" },
      { ...T, id: "x2" },
    ];
    // Abbruch vor der Antwort zu x2
    const pkg = await import("@haben/import");
    lex.setLexofficeClientFactory(
      (o) =>
        new pkg.LexofficeClient({
          ...o,
          fetch: (async (i: RequestInfo | URL, init?: RequestInit) => {
            if (String(i).endsWith("/x2")) {
              const [r] = await sql`select id from lexoffice_imports where status = 'laeuft'`;
              lex.cancelImport(r!.id as string);
              init?.signal?.throwIfAborted();
            }
            return api(i, init);
          }) as typeof fetch,
          minIntervalMs: 0,
        }),
    );
    detail = () => undefined;
    const lauf = await run();
    expect(lauf).toMatchObject({ status: "abgebrochen", error: "Abgebrochen.", progress: { lexofficeRecurring: { imported: 1 } } });
    expect(await anzahl()).toBe(vorher + 1);
    lex.setLexofficeClientFactory((o) => new pkg.LexofficeClient({ ...o, fetch: api, minIntervalMs: 0 }));
    expect((await run()).progress.lexofficeRecurring).toEqual({ imported: 1, known: 1, ended: 0 });
  });

  it("danach die Sicherung: zieht nach, lässt Vorlagen stehen und rät nicht zum Neuanlegen", async () => {
    const vorher = await anzahl();
    const zip = webZip("2099-12-02T10:00:00.000Z", [
      webEntry(21, "open", { items: [webItem], openAmount: -119, payments: [{ paymentItemType: "openExpense" }] }),
    ]);
    await lex.startWebImport("test", [{ name: "s.zip", bytes: zip }], { wait: true });
    const lauf = (await lex.latestImport())!;
    expect(lauf).toMatchObject({ status: "fertig", progress: { imported: 1, failed: [], lexofficeRecurring: { imported: 0, known: 0, ended: 0 } } });
    expect(lauf.progress.lexofficeRecurring).not.toHaveProperty("unavailable");
    expect(await anzahl()).toBe(vorher);
  });
});
