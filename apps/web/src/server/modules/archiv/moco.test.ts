import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Antworten in der Form der MOCO-REST-API v1 (https://everii-group.github.io/mocoapp-api-docs/), Fälle wie in einem echten
// Konto (Dezember 2026): Storno als eigene Rechnung mit negativem Betrag, ausgebuchte Rechnung mit Teilzahlung,
// Überzahlung, Entwurf ohne Nummer, die eigene Firma als „intern“. Namen und Beträge erfunden.
const KEY = "0123456789abcdef0123456789abcdef";
const PDF = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

const COMPANIES = [
  { id: 1, type: "customer", name: "Eigene Firma UG", identifier: "K0001", address: "", intern: true },
  {
    id: 7,
    type: "customer",
    name: "Muster GmbH",
    identifier: "K0007",
    address: "Muster GmbH\nHauptstraße 1\n12345 Musterstadt",
    country_code: "DE",
    phone: "+49 30 1234567",
  },
  { id: 8, type: "customer", name: "Erika Beispiel", identifier: "K0008", address: "Erika Beispiel", active: false },
  { id: 9, type: "supplier", name: "Lieferant Beispiel", address: "" },
];

const PEOPLE = [
  { id: 31, firstname: "Max", lastname: "Muster", work_email: "max@muster.example", job_position: "Einkauf", company: { id: 7, name: "Muster GmbH" } },
  { id: 32, firstname: "Ohne", lastname: "Firma", company: null },
];

const base = {
  currency: "EUR",
  tax: 19,
  reversed: false,
  reversal: false,
  service_period_from: null,
  service_period_to: null,
  updated_at: "2025-06-30T10:00:00Z",
};
const INVOICES = [
  {
    ...base,
    id: 101,
    customer_id: 7,
    identifier: "RE-1",
    date: "2025-03-31",
    due_date: "2025-04-14",
    status: "paid",
    title: "Betreuung März",
    recipient_address: "Muster GmbH\nHauptstraße 1",
    net_total: 100,
    gross_total: 119,
  },
  {
    ...base,
    id: 102,
    customer_id: 8,
    identifier: "RE-2",
    date: "2025-04-02",
    status: "ignored",
    reversed: true,
    reversal_invoice_id: 103,
    recipient_address: "Erika Beispiel",
    net_total: 50,
    gross_total: 59.5,
  },
  {
    ...base,
    id: 103,
    customer_id: 8,
    identifier: "RE-3",
    date: "2025-04-03",
    status: "ignored",
    reversal: true,
    reversed_invoice_id: 102,
    title: "Storno zur Rechnung RE-2",
    recipient_address: "Erika Beispiel",
    net_total: -50,
    gross_total: -59.5,
  },
  // Nach dem Stichtag in MOCO geändert: bleibt trotzdem kein offener Posten
  {
    ...base,
    id: 104,
    customer_id: 7,
    identifier: "RE-4",
    date: "2025-05-10",
    status: "ignored",
    updated_at: "2026-11-30T10:00:00Z",
    recipient_address: "Muster GmbH",
    net_total: 1000,
    gross_total: 1190,
  },
  {
    ...base,
    id: 105,
    customer_id: 7,
    identifier: "RE-5",
    date: "2025-06-01",
    due_date: "2025-06-15",
    status: "sent",
    recipient_address: "Muster GmbH",
    net_total: 200,
    gross_total: 238,
  },
  {
    ...base,
    id: 106,
    customer_id: 7,
    identifier: "RE-6",
    date: "2025-06-02",
    status: "paid",
    recipient_address: "Muster GmbH",
    net_total: 200,
    gross_total: 238,
  },
  // Reverse Charge und 0 % ohne Schalter: Die Steuerart bleibt unbekannt statt regulär
  {
    ...base,
    id: 108,
    customer_id: 7,
    identifier: "RE-8",
    date: "2025-06-04",
    status: "paid",
    tax: 0,
    vat: { tax: 0, reverse_charge: true, intra_eu: true },
    recipient_address: "Muster GmbH",
    net_total: 100,
    gross_total: 100,
  },
  {
    ...base,
    id: 109,
    customer_id: 7,
    identifier: "RE-9",
    date: "2025-06-05",
    status: "paid",
    tax: 0,
    vat: { tax: 0, reverse_charge: false, intra_eu: false },
    recipient_address: "Muster GmbH",
    net_total: 50,
    gross_total: 50,
  },
  {
    ...base,
    id: 107,
    customer_id: 7,
    identifier: null,
    date: "2025-06-03",
    status: "draft",
    recipient_address: "Muster GmbH",
    net_total: 10,
    gross_total: 11.9,
  },
];

const PAYMENTS = [
  { id: 1, date: "2025-04-10", paid_total: "119.00", invoice: { id: 101, identifier: "RE-1" } },
  { id: 2, date: "2025-05-20", paid_total: "1000.00", invoice: { id: 104, identifier: "RE-4" } },
  { id: 3, date: "2025-06-05", paid_total: 238, invoice: { id: 106, identifier: "RE-6" } },
  { id: 4, date: "2025-06-06", paid_total: 238, invoice: { id: 106, identifier: "RE-6" } },
  { id: 5, date: "2025-06-10", paid_total: 100, invoice: { id: 108, identifier: "RE-8" } },
  { id: 6, date: "2025-06-10", paid_total: 50, invoice: { id: 109, identifier: "RE-9" } },
];

const OFFERS = [
  {
    id: 501,
    identifier: "AN-1",
    date: "2025-02-01",
    status: "billed",
    title: "Angebot Website",
    currency: "EUR",
    net_total: 100,
    gross_total: 119,
    company: { id: 7, name: "Muster GmbH" },
  },
  {
    id: 502,
    identifier: "AN-2",
    date: "2025-02-02",
    status: "sent",
    currency: "EUR",
    net_total: 50,
    gross_total: 59.5,
    company: null,
    recipient_address: "Interessent Beispiel\nWeg 1",
  },
];

interface Server {
  paths: string[];
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } });
}

function fakeMoco(server: Server): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "") + url.search;
    server.paths.push(path);
    if (new Headers(init?.headers).get("authorization") !== `Token token=${KEY}`)
      return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
    const pdf = /^\/(invoices|offers)\/(\d+)\.pdf$/.exec(url.pathname.replace(/^\/api\/v1/, ""));
    if (pdf) return new Response(PDF(`${pdf[1]} ${pdf[2]}`), { headers: { "content-type": "application/pdf" } });
    switch (path) {
      case "/session":
        return json({ id: 1, uuid: "abc" });
      case "/companies?include_archived=true":
        return json(COMPANIES.slice(0, 2), { link: '<https://firma.mocoapp.com/api/v1/companies?include_archived=true&page=2>; rel="next"' });
      case "/companies?include_archived=true&page=2":
        return json(COMPANIES.slice(2));
      case "/contacts/people":
        return json(PEOPLE);
      case "/invoices/payments":
        return json(PAYMENTS);
      case "/invoices":
        return json(INVOICES);
      case "/offers":
        return json(OFFERS);
      case "/recurring_expenses":
        return json([]);
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

describe.skipIf(!testDatabaseUrl)("Umzug aus MOCO (Postgres)", () => {
  let moco: typeof import("./moco.ts");
  let abgleich: typeof import("./umzug-abgleich.ts");
  let importPkg: typeof import("@haben/import");
  let sql: postgres.Sql;
  let server: Server;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    moco = await import("./moco.ts");
    abgleich = await import("./umzug-abgleich.ts");
    importPkg = await import("@haben/import");
  }, 30_000);

  beforeEach(() => {
    server = { paths: [] };
    moco.setMocoClientFactory((o) => importPkg.createMocoClient({ ...o, fetch: fakeMoco(server), minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("lehnt eine falsche Subdomain oder einen falschen Schlüssel ab und speichert nichts", async () => {
    await expect(moco.saveMocoKey(actor, { domain: "böse domain", apiKey: KEY })).rejects.toThrow("Subdomain");
    await expect(moco.saveMocoKey(actor, { domain: "firma", apiKey: "f".repeat(32) })).rejects.toThrow("MOCO lehnt die Anmeldung ab");
    expect(await moco.mocoConnectionStatus()).toBeNull();
  });

  it("speichert den Schlüssel verschlüsselt und übernimmt Firmen, Ansprechpartner, Rechnungen mit Storno und Zahlungen und Angebote", async () => {
    expect(await moco.saveMocoKey(actor, { domain: "https://Firma.mocoapp.com/", apiKey: ` ${KEY} ` })).toEqual({ domain: "firma" });
    const [conn] = await sql`select domain, ciphertext from moco_connection`;
    expect(conn!.domain).toBe("firma");
    expect(Buffer.from(conn!.ciphertext as Uint8Array).toString("utf8")).not.toContain(KEY);

    // Ein Kontakt mit demselben Namen ohne MOCO-Herkunft wird verknüpft, nicht verdoppelt; seine Rolle bleibt
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`insert into contacts (name, is_customer, is_supplier) values ('muster gmbh', false, true)`;
    });
    await moco.startMocoImport(actor, { wait: true });
    const run = await moco.latestMocoImport();
    expect(run).toMatchObject({ status: "fertig", source: "moco", error: null });
    expect(run!.progress).toMatchObject({
      contacts: 2,
      contactsLinked: 1,
      listed: 8,
      imported: 8,
      skipped: 0,
      files: 8,
      failed: [],
      mocoOffers: { imported: 2, known: 0, withoutPdf: 0 },
    });

    const contacts = await sql`select moco_id, name, is_customer, is_supplier, kundennummer, strasse, plz, ort, telefon, archived_at is not null as archived
      from contacts where moco_id is not null order by moco_id`;
    expect(contacts).toEqual([
      {
        moco_id: "7",
        name: "muster gmbh",
        is_customer: true,
        is_supplier: true,
        kundennummer: null,
        strasse: "",
        plz: "",
        ort: "",
        telefon: "",
        archived: false,
      },
      {
        moco_id: "8",
        name: "Erika Beispiel",
        is_customer: true,
        is_supplier: false,
        kundennummer: "K0008",
        strasse: "",
        plz: "",
        ort: "",
        telefon: "",
        archived: true,
      },
      {
        moco_id: "9",
        name: "Lieferant Beispiel",
        is_customer: false,
        is_supplier: true,
        kundennummer: null,
        strasse: "",
        plz: "",
        ort: "",
        telefon: "",
        archived: false,
      },
    ]);
    expect(await sql`select p.name, p.email, p.funktion from contact_persons p join contacts c on c.id = p.contact_id where c.moco_id = '7'`).toEqual([
      { name: "Max Muster", email: "max@muster.example", funktion: "Einkauf" },
    ]);

    const vouchers = await sql`
      select v.lexoffice_id, v.type, v.number, v.status, v.gross, v.payment, c.moco_id as contact,
        (select count(*)::int from lexoffice_voucher_files f where f.voucher_id = v.id and f.role = 'pdf') as files
      from lexoffice_vouchers v left join contacts c on c.id = v.contact_id
      where v.source = 'moco' order by v.lexoffice_id`;
    expect(vouchers.map((v) => [v.lexoffice_id, v.type, v.number, v.status, v.gross, v.contact, v.files])).toEqual([
      ["moco/invoice/101", "invoice", "RE-1", "paid", 11_900, "7", 1],
      ["moco/invoice/102", "invoice", "RE-2", "voided", 5950, "8", 1],
      ["moco/invoice/103", "creditnote", "RE-3", "voided", -5950, "8", 1],
      ["moco/invoice/104", "invoice", "RE-4", "ausgebucht", 119_000, "7", 1],
      ["moco/invoice/105", "invoice", "RE-5", "sent", 23_800, "7", 1],
      ["moco/invoice/106", "invoice", "RE-6", "paid", 23_800, "7", 1],
      ["moco/invoice/108", "invoice", "RE-8", "paid", 10_000, "7", 1],
      ["moco/invoice/109", "invoice", "RE-9", "paid", 5_000, "7", 1],
    ]);
    const byId = new Map(vouchers.map((v) => [v.lexoffice_id as string, v]));
    expect(byId.get("moco/invoice/104")!.payment).toMatchObject({
      status: "balanced",
      openAmount: 0,
      items: [
        { type: "payment", date: "2025-05-20", amount: 100_000 },
        { type: "irrecoverableReceivable", date: "2025-05-10", amount: 19_000 },
      ],
    });
    expect(byId.get("moco/invoice/105")!.payment).toMatchObject({ status: "open", openAmount: 23_800 });

    const orders = await sql`select o.external_id, o.number, o.status, c.moco_id as contact, o.contact_name, f.origin
      from legacy_order_documents o left join contacts c on c.id = o.contact_id left join legacy_order_files f on f.order_id = o.id
      where o.source = 'moco' order by o.external_id`;
    expect(orders).toEqual([
      { external_id: "moco/offer/501", number: "AN-1", status: "billed", contact: "7", contact_name: "Muster GmbH", origin: "moco" },
      { external_id: "moco/offer/502", number: "AN-2", status: "sent", contact: null, contact_name: "Interessent Beispiel", origin: "moco" },
    ]);
  });

  it("meldet eine ausgebuchte Rechnung als unklar, wenn MOCO sie nach dem Stichtag geändert hat (Entscheidung des Maintainers in #2389)", async () => {
    const { openLegacyItems } = await import("./legacy-open.ts");
    // RE-4 vom 10.05.2025, 1.000 € gezahlt, Rest 190 € ausgebucht; zuletzt geändert am 30.11.2026, also vielleicht erst 2026 ausgebucht
    const amStichtag2025 = (await openLegacyItems("2025-12-31")).filter((i) => i.source === "moco");
    expect(amStichtag2025.map((i) => [i.number, i.open, i.openKnown])).toEqual([
      ["RE-4", 19_000, false],
      ["RE-5", 23_800, true],
    ]);
    expect(amStichtag2025[0]!.blocker).toContain("ausgebucht");
    // Liegt die letzte Änderung vor dem Stichtag, war die Rechnung dann schon ausgebucht: kein offener Posten
    expect((await openLegacyItems("2026-11-30")).filter((i) => i.source === "moco").map((i) => i.number)).toEqual(["RE-5"]);
  });

  it("nennt die überzahlte Rechnung im Abgleich je Jahr und lässt Reverse Charge und 0 % ohne Schalter als unbekannte Steuerart", async () => {
    const { years } = await abgleich.reconciliation();
    const year = years.find((y) => y.year === 2025)!;
    // 0 % ohne Schalter wäre sonst Inlandsumsatz im Gesamtumsatz nach § 19 Abs. 3 UStG, etwa eine sonstige Leistung in die Schweiz
    expect(year.taxTypes).toEqual(
      expect.arrayContaining([
        { taxType: "moco:eu", count: 1 },
        { taxType: "moco:0", count: 1 },
      ]),
    );
    expect(year.checks).toContainEqual({
      ok: false,
      label: "Keine überzahlte Rechnung zu prüfen",
      detail: "1 Rechnung aus MOCO mit mehr Zahlungen als Rechnungsbetrag: bitte prüfen",
    });
  });

  it("überspringt beim zweiten Abruf, was schon im Archiv liegt, und lädt keine PDFs erneut", async () => {
    await moco.startMocoImport(actor, { wait: true });
    expect((await moco.latestMocoImport())!.progress).toMatchObject({ imported: 0, skipped: 8, contacts: 0, mocoOffers: { imported: 0, known: 2 } });
    expect(server.paths.filter((p) => p.endsWith(".pdf"))).toEqual([]);
  });

  it("bricht bei einem abgelehnten Schlüssel ab, statt jede Rechnung als Fehler zu führen", async () => {
    moco.setMocoClientFactory((o) =>
      importPkg.createMocoClient({ ...o, apiKey: "x".repeat(32), fetch: fakeMoco(server), minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }),
    );
    await moco.startMocoImport(actor, { wait: true });
    expect(await moco.latestMocoImport()).toMatchObject({ status: "fehler", error: expect.stringContaining("lehnt den API-Schlüssel ab") });
  });
});
