import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

// Kaution (#1664): Wege, versteuertes Entgelt als Kaution an der Umsatzsteuer vorbei zu buchen, lehnt Haben ab
describe.skipIf(!testDatabaseUrl)("Schutz der Kaution (Postgres, #1664)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let api: typeof import("../api/index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let contactId: string;
  let token: string;
  const actor = "kaution-schutz";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    api = await import("../api/index.ts");
    mcp = await import("../mcp/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries,
      allocations, write_offs, bank_transactions, bank_imports, bank_accounts, cash_entries cascade`;
    await sql`insert into company (id, name, rechtsform, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testverleih', 'einzelunternehmen', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1',
      '198/113/10010', 'BY', 'DE89370400440532013000', 'SKR03', 'soll')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Erika Mustermann",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "kunde@example.com",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
    await mcp.setMcpEnabled(actor, true);
    token = (await mcp.createMcpToken({ name: "Shop", days: 30, scopes: ["rechnungen:entwuerfe", "angebote:entwuerfe"] }, new Date(), actor)).token;
  }, 30_000);

  const miete = { description: "Miete", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 };
  const kaution = { description: "Kaution", quantity: 1000, unit: "Psch.", unitPrice: 20_000, taxRate: 0, kaution: true };
  const kopf = () => ({
    contactId,
    issueDate: "2026-01-20",
    serviceFrom: "2026-01-20",
    serviceTo: null,
    paymentTermDays: 14,
    format: "zugferd",
    note: "",
  });
  /** Wie saveInvoiceDraft: erst das Eingabeschema, dann das Modul */
  const eingabe = (lines: object[], extra: object = {}) => invoices.draftSchema.parse({ ...kopf(), lines, ...extra });
  const fest = async (lines: object[], extra?: object) =>
    invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, eingabe(lines, extra))).id, kleinunternehmerStand, { nullsatz: true });
  const kz = async (month: number) => {
    const { kz81, tax81 } = await vat.computeVatFigures({ year: 2026, month });
    return [kz81, tax81];
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
  const versuch = async (work: () => Promise<unknown>) =>
    work().then(
      () => "gelungen",
      (e: Error) => `abgelehnt: ${e.message}`,
    );

  it("eine Korrektur macht aus versteuertem Entgelt keine Kaution", async () => {
    const original = await fest([miete]);
    expect(original).toMatchObject({ net: 100_000, tax: 19_000, gross: 119_000 });
    const korrektur = await invoices.createCorrection(actor, original.id, "2026-02-01");
    const ergebnis = await versuch(async () => {
      await invoices.updateDraft(
        actor,
        korrektur.id,
        eingabe(
          [
            { ...miete, unitPrice: -99_900 },
            { ...kaution, unitPrice: 118_880 },
          ],
          { issueDate: "2026-02-01", paymentTermDays: 0 },
        ),
      );
      await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    });
    const [stand] = await sql`select status, net, tax, gross from invoices where id = ${korrektur.id}`;
    expect({ ergebnis, status: stand!.status, kz81: await kz(2) }, JSON.stringify(stand)).toEqual({
      ergebnis: expect.stringMatching(/^abgelehnt: .*Kaution/),
      status: "draft",
      kz81: [0, 0],
    });
  }, 30_000);

  it("eine Korrektur einer Abschlagsrechnung trägt keine Kaution", async () => {
    const abschlag = await fest([miete], { variant: "abschlag" });
    const korrektur = await invoices.createCorrection(actor, abschlag.id, "2026-02-01");
    const ergebnis = await versuch(async () => {
      await invoices.updateDraft(
        actor,
        korrektur.id,
        eingabe(
          [
            { ...miete, unitPrice: -50_000 },
            { ...kaution, unitPrice: 59_000 },
          ],
          { issueDate: "2026-02-01", paymentTermDays: 0 },
        ),
      );
      await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    });
    expect(ergebnis).toMatch(/^abgelehnt: .*Kaution/);
  }, 30_000);

  it("eine Kaution hebt eine Rechnung mit negativem Entgelt nicht über 0", async () => {
    // Ohne Kaution lehnt Haben sie ab
    expect(await versuch(() => fest([{ ...miete, unitPrice: -100_000 }]))).toMatch(/Gesamtbetrag muss positiv sein/);
    const ergebnis = await versuch(() =>
      fest([
        { ...miete, unitPrice: -100_000 },
        { ...kaution, unitPrice: 119_001 },
      ]),
    );
    expect({ ergebnis, kz81: await kz(1) }).toEqual({ ergebnis: expect.stringMatching(/^abgelehnt/), kz81: [0, 0] });
  }, 30_000);

  it("eine Position zu 0 € ersetzt die Leistung neben der Kaution nicht", async () => {
    expect(await versuch(() => fest([{ ...miete, unitPrice: 0 }, kaution]))).toMatch(/^abgelehnt/);
  }, 30_000);

  it("auch ein API-Token schreibt sie nicht fest", async () => {
    const angelegt = await call("POST", "/rechnungen", {
      contactId,
      issueDate: "2026-01-20",
      serviceFrom: "2026-01-20",
      skonto: [],
      externalSource: "shop",
      externalId: "B-1",
      paymentMethod: "bereits_bezahlt",
      paidVia: "PayPal",
      paidOn: "2026-01-20",
      lines: [
        { ...miete, unitPrice: -100_000 },
        { ...kaution, unitPrice: 119_001 },
      ],
    });
    expect(angelegt.status, JSON.stringify(angelegt.body)).toBe(201);
    token = (await mcp.createMcpToken({ name: "Fest", days: 30, finalizeSource: "shop", scopes: ["rechnungen:festschreiben"] }, new Date(), actor)).token;
    const antwort = await call("POST", `/rechnungen/${angelegt.body.id}/festschreiben`, {});
    expect(antwort.status, JSON.stringify(antwort.body).slice(0, 400)).toBe(422);
  }, 30_000);

  it("die Korrektur einer Rechnung in USD trägt keine Kaution", async () => {
    const usd = { currency: "USD", exchangeRate: "2", exchangeRateDate: "2026-01-20" };
    const original = await fest([miete], usd);
    const korrektur = await invoices.createCorrection(actor, original.id, "2026-02-01");
    const ergebnis = await versuch(async () => {
      await invoices.updateDraft(
        actor,
        korrektur.id,
        eingabe(
          [
            { ...miete, unitPrice: -99_900 },
            { ...kaution, unitPrice: 50_000 },
          ],
          { issueDate: "2026-02-01", paymentTermDays: 0 },
        ),
      );
      await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    });
    const [stand] = await sql`select status, currency, net, tax, gross from invoices where id = ${korrektur.id}`;
    expect(ergebnis, JSON.stringify(stand)).toMatch(/^abgelehnt: .*Kaution/);
  }, 30_000);

  it("PATCH mit Teilfeldern hebelt die Regeln der Kaution nicht aus", async () => {
    const angelegt = await call("POST", "/rechnungen", {
      contactId,
      lines: [miete, kaution],
      skonto: [],
    });
    expect(angelegt.status, JSON.stringify(angelegt.body)).toBe(201);
    expect(angelegt.body.lines.map((l: { kaution: boolean }) => l.kaution)).toEqual([false, true]);
    const pfad = `/rechnungen/${angelegt.body.id}`;
    const versuche = [
      { skonto: [{ days: 7, percent: 200 }] },
      { currency: "USD" },
      { variant: "abschlag" },
      { taxTreatment: "reverse_charge" },
      { taxTreatment: "ig_lieferung" },
      { lines: [{ ...kaution, taxRate: 1900 }] },
      { lines: [{ ...kaution, unitPrice: -5 }] },
      { lines: [{ ...kaution, arbeitskosten: true }] },
      { lines: [{ ...kaution, discount: { type: "percent", value: 1000 } }] },
      { lines: [{ ...kaution, kaution: "true" }] },
    ];
    const status: number[] = [];
    for (const body of versuche) {
      const antwort = await call("PATCH", pfad, body);
      status.push(antwort.status);
    }
    expect(
      status.every((s) => s === 400 || s === 422),
      JSON.stringify(status),
    ).toBe(true);
    // Ein Feld ohne Bezug zur Kaution lässt sie stehen
    const harmlos = await call("PATCH", pfad, { note: "Hinweis" });
    expect([harmlos.status, harmlos.body.gross, harmlos.body.lines[1].kaution]).toEqual([200, 139_000, true]);
  }, 30_000);

  it("Angebote nehmen keine Kaution an", async () => {
    const angebot = await call("POST", "/angebote", { contactId, lines: [miete, kaution] });
    expect(angebot.status, JSON.stringify(angebot.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(angebot.body)).toMatch(/kaution/);
  });

  it.each([
    ["Kaution", {}],
    ["Kaution mit 19 %", { taxRate: 1900 }],
    ["negative Kaution", { unitPrice: -5_000 }],
  ])(
    "Zusatzzeilen zu „Rechnung aus Angebot“ nehmen keine Kaution an: %s",
    async (_, felder) => {
      const angebot = await invoices.createQuoteDraft(actor, {
        contactId,
        issueDate: "2026-01-10",
        validUntil: "2099-12-31",
        serviceFrom: null,
        serviceTo: null,
        note: "",
        lines: [miete],
      } as never);
      await invoices.finalizeQuote(actor, angebot.id);
      const antwort = await call("POST", `/angebote/${angebot.id}/rechnung`, { lines: [{ ...kaution, ...felder }] });
      expect(antwort.status, JSON.stringify(antwort.body).slice(0, 300)).toBe(400);
    },
    30_000,
  );

  const befunde = () => sql`select art, tabelle, zeile, befund from haben_integrity_problems(100)`;

  it("nach dem Festschreiben ist die Kaution gesperrt, im Entwurf protokolliert", async () => {
    const final = await fest([{ ...miete, taxRate: 0 }, miete, kaution]);
    const zeilen = await sql`select id, kaution from invoice_lines where invoice_id = ${final.id} order by position`;
    await expect(sql`update invoice_lines set kaution = true where id = ${zeilen[0]!.id}`).rejects.toThrow();
    await expect(sql`update invoice_lines set kaution = null where id = ${zeilen[2]!.id}`).rejects.toThrow();
    await expect(sql`delete from invoice_lines where id = ${zeilen[2]!.id}`).rejects.toThrow();
    const [protokoll] =
      await sql`select count(*)::int as n from audit_log where table_name = 'invoice_lines' and to_jsonb(audit_log)::text like '%"kaution": true%'`;
    expect(protokoll!.n).toBeGreaterThan(0);
    expect(await befunde()).toEqual([]);
  }, 30_000);

  it("Storno mit Kaution geht und gleicht aus", async () => {
    const original = await fest([miete, kaution]);
    const storno = await invoices.cancelInvoice(actor, original.id, "2026-02-01");
    expect(storno).toMatchObject({ kind: "storno", status: "final", net: -100_000, tax: -19_000, gross: -139_000 });
    expect(await kz(2)).toEqual([-100_000, -19_000]);
  }, 30_000);

  it("1 Cent Leistung genügt, Rabatt auf 0 € und Gesamtrabatt auf 0 € nicht", async () => {
    expect(await versuch(() => fest([{ ...miete, unitPrice: 1 }, kaution]))).toBe("gelungen");
    expect(await versuch(() => fest([{ ...miete, discount: { kind: "prozent", value: 10_000 } }, kaution]))).toMatch(/^abgelehnt/);
    expect(await versuch(() => fest([miete, kaution], { discount: { kind: "prozent", value: 10_000 } }))).toMatch(/^abgelehnt/);
  }, 30_000);
});
