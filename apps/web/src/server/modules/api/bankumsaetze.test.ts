import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitEinerVerbindung } from "../../test-db-verbindung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { dkbCsv } from "../bank/test-kontoauszug.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

vi.mock("../belege/extraction.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../belege/extraction.ts")>()),
  extractionAvailable: () => false,
}));

/*
 * Bankumsätze mit ihrem Zuordnungsstand lesen (#2857): eigenes Recht, Filter wie im Bankabgleich, Zuordnungen je Art und
 * die Kennungen der externen Quelle. Zugeordnet wird mit den Funktionen des Bankabgleichs. Erfundene Daten.
 */
describe.skipIf(!testDatabaseUrl)("REST-API /api/v1/bankumsaetze (Postgres, #2857)", () => {
  let api: typeof import("./index.ts");
  let schemas: typeof import("./bankumsaetze.ts");
  let mcp: typeof import("../mcp/index.ts");
  let bank: typeof import("../bank/index.ts");
  let belege: typeof import("../belege/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id, name, email, role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    schemas = await import("./bankumsaetze.ts");
    mcp = await import("../mcp/index.ts");
    bank = await import("../bank/index.ts");
    belege = await import("../belege/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, import_resolutions, import_conflicts, import_movements, import_batches, import_sources,
      bank_duplicate_decisions, bank_duplicate_reviews, bank_neutralizations, allocations, bank_private_marks, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_splits, document_amounts, documents, vat_returns, invoice_lines, invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
  });

  type Json = Record<string, unknown> & { error?: { code: string; message: string } };

  async function token(scopes: import("../mcp/index.ts").TokenScope[] = ["bank:lesen"]) {
    await mcp.setMcpEnabled(actor, true);
    return (await mcp.createMcpToken({ name: "Belegkontrolle", days: 30, scopes }, new Date(), actor)).token;
  }

  async function call(t: string, method: string, path: string, body?: unknown) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  }

  /** Eine Seite der Liste, gegen das Schema der OpenAPI-Beschreibung geprüft */
  async function liste(t: string, query = "") {
    const { status, json } = await call(t, "GET", `/bankumsaetze${query}`);
    expect(status, JSON.stringify(json)).toBe(200);
    return schemas.bankTransactionListSchema.parse(json);
  }
  const ids = async (t: string, query: string) => (await liste(t, query)).data.map((u) => u.id);

  async function umsatz(t: string, id: string) {
    const { status, json } = await call(t, "GET", `/bankumsaetze/${id}`);
    expect(status, JSON.stringify(json)).toBe(200);
    return schemas.bankTransactionSchema.parse(json);
  }

  /** Umsätze im Girokonto: Datum, Gegenpartei, Verwendungszweck, Betrag wie „-119,00“; Kennungen in der Reihenfolge der Buchungstage */
  async function umsaetze(...rows: [string, string, string, string][]): Promise<string[]> {
    await bank.importStatement(actor, dkbCsv(rows), null);
    return (await sql`select id from bank_transactions order by booking_date, purpose`).map((r) => r.id as string);
  }

  /** Gebuchter Beleg über die Bank, 119,00 € brutto */
  async function beleg() {
    const { id } = await belege.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 5, 1]),
      filename: "beleg.jpg",
    });
    await belege.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Beispiel Hosting GmbH",
        supplierUstId: "",
        invoiceNumber: "R-1",
        documentDate: "2026-09-10",
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      }),
    );
    await belege.bookDocument(actor, id);
    return id;
  }

  /** Festgeschriebene Ausgangsrechnung über 1.190,00 € brutto */
  async function rechnung() {
    const kunde = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: "Beispiel Kunde GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@kunde.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await rechnungen.createDraft(actor, {
      contactId: kunde.id,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistungen August", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    return (await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand)).id as string;
  }

  /** Felder einer Zuordnung ohne Bezug; der Test nennt nur, was seine Art trägt */
  const ohneBezug = { invoiceId: null, documentId: null, vatReturnId: null, category: null };
  const OHNE_QUELLE = { provider: null, externalAccountId: null, sourceEventId: null, component: null };

  it("liest nur mit bank:lesen, und bank:lesen liefert und liest nichts anderes", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Hosting GmbH", "Rechnung R-1", "-119,00"]);
    const andere = await token(mcp.TOKEN_SCOPES.filter((scope) => scope !== "bank:lesen" && !(mcp.QUELLEN_RECHTE as readonly string[]).includes(scope)));
    expect((await call(andere, "GET", "/bankumsaetze")).status).toBe(403);
    expect((await call(andere, "GET", `/bankumsaetze/${id}`)).status).toBe(403);
    const t = await token();
    expect((await liste(t)).total).toBe(1);
    for (const [method, path] of [
      ["GET", "/bankquellen"],
      ["POST", "/bankimporte"],
      ["GET", "/belege"],
      ["GET", "/uebersicht"],
    ] as const) {
      expect((await call(t, method, path, method === "POST" ? {} : undefined)).status, path).toBe(403);
    }
  });

  it("nennt je Umsatz Konto, Buchungstag, Betrag, Gegenpartei, Verwendungszweck und den offenen Teil", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Hosting GmbH", "Rechnung R-1", "-119,00"]);
    const [konto] = await sql`select id, name from bank_accounts`;
    const t = await token();
    const erwartet = {
      id,
      accountId: konto!.id,
      accountName: konto!.name,
      bookingDate: "2026-09-15",
      amount: -11_900,
      counterpartyName: "Beispiel Hosting GmbH",
      purpose: "Rechnung R-1",
      open: -11_900,
      privateMarked: false,
      allocations: [],
      ...OHNE_QUELLE,
    };
    // toEqual auf der rohen Antwort: kein weiteres Feld, etwa die IBAN der Gegenpartei oder ein Vorschlag
    expect((await call(t, "GET", "/bankumsaetze")).json).toEqual({ data: [erwartet], total: 1, limit: 100, offset: 0 });
    expect((await call(t, "GET", `/bankumsaetze/${id}`)).json).toEqual(erwartet);
  });

  it("filtert nach Stand, Konto und Zeitraum und blättert ohne Lücke, der neueste zuerst", async () => {
    const [a, b, c, d] = await umsaetze(
      ["15.09.26", "Beispiel Bank", "Kontoführung September", "-9,90"],
      ["20.09.26", "Beispiel Kunde", "Zahlung 1", "50,00"],
      ["20.09.26", "Beispiel Kunde", "Zahlung 2", "60,00"],
      ["25.09.26", "Beispiel Bank", "Kontoführung Oktober", "-9,90"],
    );
    await bank.allocate(actor, { kind: "gebuehren", transactionId: a!, amount: -990 });
    const t = await token();
    expect((await ids(t, "")).toSorted()).toEqual([a, b, c, d].toSorted());
    expect(await ids(t, "?status=zugeordnet")).toEqual([a]);
    expect((await ids(t, "?status=offen")).toSorted()).toEqual([b, c, d].toSorted());
    expect((await ids(t, "?from=2026-09-20&to=2026-09-20")).toSorted()).toEqual([b, c].toSorted());
    expect(await ids(t, "?from=2026-09-21")).toEqual([d]);
    expect(await ids(t, "?to=2026-09-15")).toEqual([a]);
    const [konto] = await sql`select id from bank_accounts`;
    expect((await liste(t, `?accountId=${konto!.id}`)).total).toBe(4);
    expect(await liste(t, `?accountId=${randomUUID()}`)).toMatchObject({ data: [], total: 0 });

    const alle = await ids(t, "");
    expect([alle[0], alle[3]]).toEqual([d, a]);
    const seiten = await Promise.all([0, 1, 2, 3].map((offset) => liste(t, `?limit=1&offset=${offset}`)));
    expect(seiten.map((s) => s.data[0]!.id)).toEqual(alle);
    expect(seiten.map((s) => [s.total, s.limit, s.offset])).toEqual([0, 1, 2, 3].map((offset) => [4, 1, offset]));
    expect(await liste(t, "?limit=1&offset=4")).toMatchObject({ data: [], total: 4 });
    // Die Anzahl folgt dem Filter, nicht der Seite
    expect(await liste(t, "?status=offen&limit=1")).toMatchObject({ total: 3 });
  });

  it("blättert auch durch viele Umsätze eines Imports am selben Tag, ohne einen doppelt zu nennen oder auszulassen", async () => {
    await umsaetze(...Array.from({ length: 60 }, (_, i): [string, string, string, string] => ["20.09.26", "Beispiel Kunde", `Zahlung ${i}`, `${i + 1},00`]));
    const t = await token();
    const seiten = await Promise.all(Array.from({ length: 9 }, (_, seite) => ids(t, `?limit=7&offset=${seite * 7}`)));
    expect(new Set(seiten.flat()).size).toBe(60);
    expect(seiten.flat()).toEqual(await ids(t, ""));
  });

  it("trennt mit accountId zwei Konten, und jeder Umsatz nennt sein eigenes", async () => {
    await umsaetze(["15.09.26", "Beispiel Bank", "Kontoführung", "-9,90"]);
    const [giro] = await sql`select id, name from bank_accounts`;
    const zweites = await bank.createAccount(actor, { name: "Rücklagen", iban: "DE02120300000000202051" });
    await bank.umsatzEintragen(actor, {
      id: randomUUID(),
      bankAccountId: zweites.id,
      bookingDate: "2026-09-16",
      amount: 5_000,
      counterpartyName: "Beispiel Kunde",
      purpose: "Zahlung",
    });
    const t = await token();
    expect(await liste(t, `?accountId=${zweites.id}`)).toMatchObject({ total: 1, data: [{ accountId: zweites.id, accountName: "Rücklagen", amount: 5_000 }] });
    expect(await liste(t, `?accountId=${giro!.id}`)).toMatchObject({ total: 1, data: [{ accountId: giro!.id, accountName: giro!.name, amount: -990 }] });
    expect((await liste(t)).total).toBe(2);
  });

  it("lehnt unbekannte Filter und ungültige Werte mit 400 ab, einen unbekannten Umsatz mit 404", async () => {
    const t = await token();
    for (const query of [
      "?status=open",
      "?from=2026-02-30",
      "?from=0000-01-01",
      "?to=0000-12-31",
      "?to=30.09.2026",
      "?accountId=1",
      "?konto=1",
      "?limit=501",
    ]) {
      expect((await call(t, "GET", `/bankumsaetze${query}`)).status, query).toBe(400);
    }
    expect((await call(t, "GET", `/bankumsaetze/${randomUUID()}`)).status).toBe(404);
  });

  it("nennt bei Rechnung und Beleg deren Kennung und bei Teilzuordnung den offenen Rest", async () => {
    const [belegId, rechnungId] = [await beleg(), await rechnung()];
    const [ausgang, eingang] = await umsaetze(
      ["15.09.26", "Beispiel Hosting GmbH", "Rechnung R-1", "-150,00"],
      ["16.09.26", "Beispiel Kunde GmbH", "Zahlung", "1.190,00"],
    );
    await bank.allocate(actor, { kind: "document", transactionId: ausgang!, documentId: belegId, amount: -11_900 });
    await bank.allocate(actor, { kind: "invoice", transactionId: eingang!, invoiceId: rechnungId, amount: 119_000 });
    const t = await token();
    expect(await umsatz(t, ausgang!)).toMatchObject({
      amount: -15_000,
      open: -3_100,
      allocations: [{ ...ohneBezug, kind: "document", amount: -11_900, documentId: belegId }],
    });
    expect(await umsatz(t, eingang!)).toMatchObject({ open: 0, allocations: [{ ...ohneBezug, kind: "invoice", amount: 119_000, invoiceId: rechnungId }] });
    // Teilweise zugeordnet ist noch offen; die Liste nennt dieselben Zuordnungen am richtigen Umsatz
    expect(await ids(t, "?status=offen")).toEqual([ausgang]);
    expect(await ids(t, "?status=zugeordnet")).toEqual([eingang]);
    expect((await liste(t)).data).toEqual([await umsatz(t, eingang!), await umsatz(t, ausgang!)]);
  });

  it("nennt bei Direktbuchung die Art und die Kategorie, bei einer Steuerzahlung die Voranmeldung, und jeden Teil einer Aufteilung", async () => {
    const [hosting, privat, ust, geteilt] = await umsaetze(
      ["15.09.26", "Beispiel Hosting GmbH", "Hosting", "-11,90"],
      ["16.09.26", "Erika Beispiel", "Miete privat", "-500,00"],
      ["17.09.26", "Finanzamt Regensburg", "Umsatzsteuer August", "-190,00"],
      ["18.09.26", "Beispiel Bank", "Sammler", "-30,00"],
    );
    const [voranmeldung] = await sql`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
      values (2026, 8, 19000, 'sent', 'manuell', now(), now()) returning id`;
    await bank.allocate(actor, { kind: "kategorie", transactionId: hosting!, amount: -1_190, kategorie: { kategorie: "software", steuersatz: 0 } });
    await bank.allocate(actor, { kind: "privat", transactionId: privat!, amount: -50_000 });
    await bank.allocate(actor, { kind: "ustva", transactionId: ust!, vatReturnId: voranmeldung!.id, amount: -19_000 });
    await bank.allocateSplit(actor, {
      transactionId: geteilt!,
      parts: [
        { kind: "gebuehren", amount: -1_000 },
        { kind: "privat", amount: -2_000 },
      ],
    });
    const t = await token();
    const zuordnungen = async (id: string) => (await umsatz(t, id)).allocations;
    expect(await zuordnungen(hosting!)).toEqual([{ ...ohneBezug, kind: "kategorie", amount: -1_190, category: "software" }]);
    expect(await zuordnungen(privat!)).toEqual([{ ...ohneBezug, kind: "privat", amount: -50_000 }]);
    expect(await zuordnungen(ust!)).toEqual([{ ...ohneBezug, kind: "ustVorauszahlung", amount: -19_000, vatReturnId: voranmeldung!.id }]);
    expect(await zuordnungen(geteilt!)).toEqual([
      { ...ohneBezug, kind: "gebuehren", amount: -1_000 },
      { ...ohneBezug, kind: "privat", amount: -2_000 },
    ]);
  });

  it("lässt eine aufgehobene Zuordnung weg, der Umsatz ist wieder offen und eine neue Zuordnung steht allein da", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Bank", "Kontoführung", "-9,90"]);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: id!, amount: -990 });
    const [zuordnung] = await sql`select id from allocations`;
    await bank.reverseAllocation(actor, zuordnung!.id);
    const t = await token();
    expect(await umsatz(t, id!)).toMatchObject({ open: -990, allocations: [] });
    expect(await ids(t, "?status=offen")).toEqual([id]);
    await bank.allocate(actor, { kind: "privat", transactionId: id!, amount: -990 });
    expect(await umsatz(t, id!)).toMatchObject({ open: 0, allocations: [{ ...ohneBezug, kind: "privat", amount: -990 }] });
  });

  it("zeigt als privat gekennzeichnete Umsätze nur mit status=alle", async () => {
    const [id] = await umsaetze(["15.09.26", "Erika Beispiel", "Wocheneinkauf", "-80,00"]);
    await sql`update bank_accounts set purpose = 'privat'`;
    await bank.markierePrivat(actor, id!);
    const t = await token();
    expect(await umsatz(t, id!)).toMatchObject({ privateMarked: true, open: -8_000, allocations: [] });
    expect(await ids(t, "")).toEqual([id]);
    expect(await ids(t, "?status=offen")).toEqual([]);
    expect(await ids(t, "?status=zugeordnet")).toEqual([]);
  });

  it("zählt eine bestätigte Dublette und verrechnete Umsätze als erledigt, ohne Zuordnung", async () => {
    const [doppelt, original, hin, zurueck] = await umsaetze(
      ["15.09.26", "Beispiel Hosting GmbH", "Rechnung R-1", "-119,00"],
      ["16.09.26", "Beispiel Hosting GmbH", "Rechnung R-1", "-119,00"],
      ["17.09.26", "Beispiel Bank", "Fehlbuchung", "-20,00"],
      ["18.09.26", "Beispiel Bank", "Fehlbuchung Korrektur", "20,00"],
    );
    await bank.markiereManuelleDublette(actor, { transactionId: doppelt!, originalId: original!, requestId: randomUUID() });
    await bank.neutralizeTransactions(actor, { transactionId: hin!, counterTransactionId: zurueck!, note: "Fehlbuchung der Bank" });
    const t = await token();
    for (const id of [doppelt!, hin!, zurueck!]) expect(await umsatz(t, id)).toMatchObject({ open: 0, allocations: [] });
    expect(await ids(t, "?status=zugeordnet")).toEqual([zurueck, hin, doppelt]);
    expect(await ids(t, "?status=offen")).toEqual([original]);
  });

  it("liest offenen Teil und Zuordnungen aus demselben Stand, auch wenn währenddessen jemand zuordnet", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Bank", "Kontoführung", "-9,90"]);
    const t = await token();
    const pausierer = (await import("postgres")).default(testDatabaseUrl!, { max: 1 });
    const lesen = () => Promise.all([umsatz(t, id!), liste(t, "?status=offen")]);
    let gelesen: ReturnType<typeof lesen> | undefined;
    try {
      await pausierer.begin(async (sitzung) => {
        // Hält das Lesen an, nachdem es den offenen Teil gelesen hat und bevor es die Zuordnungen liest (mitStand)
        await sitzung`lock table import_sources in access exclusive mode`;
        const [{ pid }] = (await sitzung`select pg_backend_pid() as pid`) as unknown as [{ pid: number }];
        gelesen = lesen();
        void gelesen.catch(() => {});
        await vi.waitFor(async () => expect(await sql`select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`).toHaveLength(2), 5_000);
        await sitzung`insert into allocations (transaction_id, kind, amount) values (${id!}, 'privat', -990)`;
      });
    } finally {
      await pausierer.end();
    }
    const vorher = { open: -990, allocations: [] };
    expect(await gelesen).toMatchObject([vorher, { total: 1, data: [vorher] }]);
    expect(await lesen()).toMatchObject([
      { open: 0, allocations: [{ kind: "privat" }] },
      { total: 0, data: [] },
    ]);
  });

  it("nennt nacheinander gebuchte Zuordnungen in dieser Reihenfolge, auch wenn die erste der größere Abgang ist", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Bank", "Sammler", "-100,00"]);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: id!, amount: -9_000 });
    await bank.allocate(actor, { kind: "privat", transactionId: id!, amount: -500 });
    expect((await umsatz(await token(), id!)).allocations.map((z) => [z.kind, z.amount])).toEqual([
      ["gebuehren", -9_000],
      ["privat", -500],
    ]);
  });

  it("kommt mit der Verbindung seiner Transaktion aus", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Bank", "Kontoführung", "-9,90"]);
    const t = await token();
    expect(await mitEinerVerbindung(() => liste(t))).toMatchObject({ total: 1 });
    expect(await mitEinerVerbindung(() => umsatz(t, id!))).toMatchObject({ open: -990 });
  }, 30_000);

  it("lässt ausgeschlossene Konten weg, auch einzeln und mit accountId", async () => {
    const [id] = await umsaetze(["15.09.26", "Beispiel Bank", "Kontoführung", "-9,90"]);
    const [konto] = await sql`select id from bank_accounts`;
    await bank.excludeAccount(actor, konto!.id);
    const t = await token();
    expect(await liste(t)).toMatchObject({ data: [], total: 0 });
    expect(await liste(t, `?accountId=${konto!.id}`)).toMatchObject({ data: [], total: 0 });
    expect((await call(t, "GET", `/bankumsaetze/${id}`)).status).toBe(404);
  });

  describe("Umsätze aus einer externen Quelle", () => {
    const QUELLE = { provider: "haben-ebay", externalAccountId: "verkaeufer-beispiel" };
    const bewegung = (sourceEventId: string, component: "main" | "fee", amount: number) => ({
      sourceEventId,
      component,
      kind: "payment",
      bookingDate: "2026-10-03",
      amount,
      currency: "EUR",
      counterpartyName: "Erika Beispiel",
      purpose: "Bestellung",
    });
    const liefern = (t: string, key: string, movements: ReturnType<typeof bewegung>[]) =>
      call(t, "POST", "/bankimporte", {
        contractVersion: 1,
        ...QUELLE,
        idempotencyKey: key,
        fetchedAt: "2026-10-31T23:00:00+01:00",
        coverage: { from: "2026-10-01", to: "2026-10-31" },
        part: { fetchId: key, index: 0, last: true },
        movements,
      });

    async function quelle() {
      const [konto] = await sql`insert into bank_accounts (name, purpose, provider) values ('eBay', 'zahlungsdienstleister', 'ebay') returning id`;
      await bank.addExternalSource(actor, { accountId: konto!.id, ...QUELLE, cutoverDate: "2026-10-01" });
      return konto!.id as string;
    }

    it("nennt die Kennungen der Lieferung: zwei gleiche Zahlungen am selben Tag und die Gebühr bleiben unterscheidbar", async () => {
      const accountId = await quelle();
      const t = await token(["bank:lesen", "bank:importieren"]);
      expect((await liefern(t, "l-1", [bewegung("S-1", "main", 4999), bewegung("S-1", "fee", -500), bewegung("S-2", "main", 4999)])).status).toBe(201);
      const { data } = await liste(t);
      const kennungen = data.map(({ amount, provider, externalAccountId, sourceEventId, component }) => ({
        amount,
        provider,
        externalAccountId,
        sourceEventId,
        component,
      }));
      expect(kennungen).toHaveLength(3);
      expect(kennungen).toEqual(
        expect.arrayContaining([
          { amount: 4999, ...QUELLE, sourceEventId: "S-1", component: "main" },
          { amount: -500, ...QUELLE, sourceEventId: "S-1", component: "fee" },
          { amount: 4999, ...QUELLE, sourceEventId: "S-2", component: "main" },
        ]),
      );
      expect(data.every((u) => u.accountId === accountId && u.accountName === "eBay")).toBe(true);
      expect(await umsatz(t, data[0]!.id)).toEqual(data[0]);
    });

    it("nennt sie auch an einem Umsatz, den eine Person nach einem Konflikt als weiteren übernommen hat", async () => {
      await quelle();
      const t = await token(["bank:lesen", "bank:importieren"]);
      await liefern(t, "l-1", [bewegung("S-1", "main", 4999)]);
      expect((await liefern(t, "l-2", [bewegung("S-1", "main", 5999)])).status).toBe(409);
      const [konflikt] = await bank.openConflicts();
      await bank.resolveConflict(actor, { conflictId: konflikt!.id, decision: "add" });
      const { data } = await liste(t);
      expect(data.map((u) => u.amount).toSorted()).toEqual([4999, 5999]);
      for (const u of data) expect(u).toMatchObject({ ...QUELLE, sourceEventId: "S-1", component: "main" });
    });

    it("nennt keine Kennungen an Umsätzen aus einem eigenen Abruf von Haben", async () => {
      const [id] = await umsaetze(["15.09.26", "Beispiel Kunde", "Zahlung", "49,99"]);
      // Auch die eigenen Abrufe (INTERNAL_PROVIDERS) speichern ihre Bewegungen nach dem Importvertrag
      const [source] = await sql`insert into import_sources (bank_account_id, provider, external_account_id, account_kind)
        select bank_account_id, 'enablebanking', 'konto-kennung', 'bank' from bank_transactions returning id`;
      const [batch] = await sql`insert into import_batches (source_id, idempotency_key, fetch_id, part_index, part_last, coverage_from, coverage_to, blocking,
          fingerprint, bank_import_id, complete)
        select ${source!.id}, 'a-1', 'a-1', 0, true, '2026-09-01', '2026-09-30', 0, 'f', import_id, true from bank_transactions returning id`;
      await sql`insert into import_movements (source_id, batch_id, source_event_id, component, kind, booking_date, amount, currency, details, transaction_id)
        select ${source!.id}, ${batch!.id}, 'E-1', 'main', 'payment', booking_date, amount, 'EUR', '{}', id from bank_transactions`;
      expect(await umsatz(await token(), id!)).toMatchObject({ amount: 4999, ...OHNE_QUELLE });
    });
  });
});
