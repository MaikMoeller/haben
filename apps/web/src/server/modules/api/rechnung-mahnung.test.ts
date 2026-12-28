import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Mahnung über die API (#3562): nächste Stufe für eine überfällige Rechnung der Quelle, Gebühr und Texte aus den
 * Einstellungen; nicht, solange im Bankabgleich ein passender Eingang auf seine Zuordnung wartet
 */
describe.skipIf(!testDatabaseUrl)("Mahnung über die API mit Recht je Quelle (#3562)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let mailVersand: typeof import("../mail/mail.ts");
  let integrity: typeof import("../auswertungen/integrity.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let contactId: string;
  let sent: { to?: unknown; subject?: unknown; attachments?: { filename?: string }[] }[] = [];

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    mailVersand = await import("../mail/mail.ts");
    integrity = await import("../auswertungen/integrity.ts");
    mailVersand.setMailTransportForTests(() => ({
      sendMail: async (message) => {
        sent.push(message as never);
        return {};
      },
    }));
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(async () => {
    sent = [];
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-15T10:00:00Z") });
    await leeren(sql)`truncate seals, audit_log, audit_chain, webhook_deliveries, webhooks, mcp_calls, mcp_tokens, mail_log, mail_settings,
      dunnings, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices, invoice_number_counters, contact_versions, contacts,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, kontenrahmen, dunning)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'SKR03',
              '{"baseRate": 127, "fees": {"1": 0, "2": 500, "3": 1000}, "deadlineDays": 10}')`;
    await mcp.setMcpEnabled(actor, true);
    contactId = (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name: "Erika Mustermann",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "erika@example.com",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  }, 30_000);

  async function mailZugang() {
    await mailVersand.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "test",
      password: "testpasswort",
      fromAddress: "rechnung@example.com",
      reminderTo: "inhaber@example.com",
      remindersEnabled: false,
      reminderDays: [],
    });
  }

  /** Festgeschriebene Rechnung vom 1. September, fällig am 15.; ohne Quelle wie in Haben angelegt */
  async function rechnung(reference: { externalSource: string; externalId: string } | null, issueDate = "2026-09-01") {
    const input = rechnungen.draftSchema.parse({
      contactId,
      issueDate,
      serviceFrom: issueDate,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      taxTreatment: "regulaer",
      priceMode: "netto",
      lines: [{ description: "Abo September", quantity: 1000, unit: "Monat", unitPrice: 2_000, taxRate: 1900 }],
    });
    const draft = reference ? (await rechnungen.createDraftForReference(actor, input, reference)).invoice : await rechnungen.createDraft(actor, input);
    return rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  const token = (scopes: string[], finalizeSource: string | null = "abo") =>
    mcp.createMcpToken({ name: "Abo-Plattform", days: 365, scopes: scopes as never, finalizeSource }, new Date(), actor);

  const request = (bearer: string, path: string, body?: unknown) =>
    api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  const mahnungen = async (invoiceId: string) => sql`select level, fee, total from dunnings where invoice_id = ${invoiceId} order by created_at`;

  it("das Recht gilt nur mit einer Quelle; der Haken für unbezahlte Entwürfe gehört nur zum Festschreiben", async () => {
    await rechnung({ externalSource: "abo", externalId: "1" });
    await expect(token(["rechnungen:mahnen"], null)).rejects.toThrow(/Quelle wählen/);
    const { id } = await mcp.createMcpToken(
      { name: "Mahnlauf", days: 365, scopes: ["rechnungen:mahnen"], finalizeSource: "abo", finalizeUnpaid: true },
      new Date(),
      actor,
    );
    const [gespeichert] = await sql`select finalize_source, finalize_unpaid from mcp_tokens where id = ${id}`;
    expect({ ...gespeichert }).toEqual({ finalize_source: "abo", finalize_unpaid: false });
  });

  it("ohne Recht oder für eine fremde Quelle 403, für eine in Haben angelegte Rechnung 422; keine Mahnung entsteht", async () => {
    const eigene = await rechnung({ externalSource: "abo", externalId: "1" });
    const fremde = await rechnung({ externalSource: "shop", externalId: "1" });
    const vonHand = await rechnung(null);
    const { token: ohne } = await token(["rechnungen:festschreiben", "rechnungen:lesen"]);
    const { token: mahnen } = await token(["rechnungen:mahnen"]);

    const fehlt = await request(ohne, `/rechnungen/${eigene.id}/mahnungen`, { level: 1 });
    expect(fehlt.status).toBe(403);
    expect(await fehlt.json()).toMatchObject({ error: { message: expect.stringMatching(/rechnungen:mahnen/) } });
    const fremd = await request(mahnen, `/rechnungen/${fremde.id}/mahnungen`, { level: 1 });
    expect(fremd.status).toBe(403);
    expect(await fremd.json()).toMatchObject({ error: { code: "forbidden", message: expect.stringMatching(/„abo“/) } });
    const ohneReferenz = await request(mahnen, `/rechnungen/${vonHand.id}/mahnungen`, { level: 1 });
    expect(ohneReferenz.status).toBe(422);
    expect(await ohneReferenz.json()).toMatchObject({ error: { code: "unprocessable", message: expect.stringMatching(/externer Referenz/) } });
    // Das Recht zum Mahnen schließt das Lesen ein wie das zum Festschreiben, für jede Rechnung
    expect((await request(mahnen, `/rechnungen/${vonHand.id}/mahnungen`)).status).toBe(200);
    expect(await sql`select id from dunnings`).toHaveLength(0);
  });

  it("Mahnung ohne Versand: Stufe, Gebühr und Frist aus den Einstellungen, Änderungsprotokoll mit dem Token, Wiederholung ohne zweite", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "4711" });
    const { id: tokenId, token: bearer } = await token(["rechnungen:mahnen"]);

    const vorher = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`);
    expect(await vorher.json()).toMatchObject({ invoiceId: invoice.id, overdue: true, open: 2_380, nextLevel: 1, waiting: false, data: [] });

    const response = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      invoiceId: invoice.id,
      level: 1,
      levelLabel: "Zahlungserinnerung",
      date: "2026-10-15",
      dueDate: "2026-10-25",
      open: 2_380,
      fee: 0,
      total: 2_380,
      gemahnt: true,
      versand: { status: "nicht_verlangt" },
    });
    expect(body.pdfUrl).toBe(`http://localhost:3000/api/v1/rechnungen/${invoice.id}/mahnungen/${body.id}/pdf`);
    const pdf = await request(bearer, `/rechnungen/${invoice.id}/mahnungen/${body.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toMatch(/application\/pdf/);
    expect(pdf.headers.get("content-disposition")).toMatch(/Zahlungserinnerung-/);
    expect((await sql`select distinct actor from audit_log where table_name = 'dunnings' and row_id = ${body.id}`).map((r) => r.actor)).toEqual([
      `api:${tokenId}:Abo-Plattform`,
    ]);

    const nochmal = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 });
    expect(await nochmal.json()).toMatchObject({ id: body.id, gemahnt: false });
    expect(await mahnungen(invoice.id)).toHaveLength(1);

    const stand = await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`)).json();
    expect(stand).toMatchObject({ nextLevel: 2, waiting: true, data: [{ id: body.id, level: 1, dueDate: "2026-10-25" }] });

    // Die nächste Stufe mit der Gebühr aus den Einstellungen; die frühere ist danach gesperrt wie in Haben
    const zweite = await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 2, flatFee: false, interest: null })).json();
    expect(zweite).toMatchObject({ level: 2, levelLabel: "1. Mahnung", fee: 500, total: 2_880, gemahnt: true });
    expect(await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).json()).toMatchObject({ id: body.id, gemahnt: false });
    expect((await mahnungen(invoice.id)).map((m) => Number(m.level))).toEqual([1, 2]);

    const { problems, triggerHints } = await integrity.checkIntegrity();
    expect([...problems, ...triggerHints]).toEqual([]);
  }, 60_000);

  it("Mahnung mit Versand: Mail mit PDF an den Kunden, beim Wiederholen keine zweite; ohne Zugang 422 und nichts angelegt", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "4711" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);

    const ohneZugang = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
    expect(ohneZugang.status).toBe(422);
    expect(await ohneZugang.json()).toMatchObject({ error: { message: expect.stringMatching(/E-Mail-Zugang/) } });
    expect(await mahnungen(invoice.id)).toHaveLength(0);

    await mailZugang();
    const response = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ gemahnt: true, versand: { status: "gesendet" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("erika@example.com");
    expect(sent[0]!.attachments?.map((a) => a.filename)).toEqual([expect.stringMatching(/^Zahlungserinnerung-.*\.pdf$/)]);
    expect(await sql`select dunning_id from mail_log where kind = 'mahnung' and ok`).toEqual([{ dunning_id: body.id }]);

    expect(await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true })).json()).toMatchObject({
      id: body.id,
      gemahnt: false,
      versand: { status: "schon_gesendet" },
    });
    expect(sent).toHaveLength(1);
  }, 60_000);

  it("zwei Aufrufe mit senden zugleich, neu oder für eine vorhandene Stufe: eine Mail an den Kunden", async () => {
    // Ein langsamer Mailserver: Der zweite Aufruf kommt, während die erste Mail noch unterwegs ist (etwa ein Wiederholen nach Zeitüberschreitung)
    mailVersand.setMailTransportForTests(() => ({
      sendMail: async (message) => {
        sent.push(message as never);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return {};
      },
    }));
    await mailZugang();
    const neu = await rechnung({ externalSource: "abo", externalId: "6001" });
    const vorhanden = await rechnung({ externalSource: "abo", externalId: "6002" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    expect((await request(bearer, `/rechnungen/${vorhanden.id}/mahnungen`, { level: 1 })).status).toBe(200);

    for (const invoice of [neu, vorhanden]) {
      sent = [];
      const antworten = await Promise.all([1, 2].map(() => request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true })));
      const versand = await Promise.all(antworten.map(async (r) => ((await r.json()) as { versand: { status: string } }).versand.status));
      expect(versand.sort()).toEqual(["gesendet", "schon_gesendet"]);
      expect(sent).toHaveLength(1);
    }
    expect(await sql`select dunning_id from mail_log where kind = 'mahnung' and ok`).toHaveLength(2);
  }, 60_000);

  /** Mehr gleichzeitige Aufrufe mit senden als Verbindungen im Pool (10), bei langsamem Mailserver; antwortet einer nicht in 20 s, „haengt“ */
  async function zwoelfZugleich(vorher: boolean) {
    mailVersand.setMailTransportForTests(() => ({
      sendMail: async (message) => {
        sent.push(message as never);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return {};
      },
    }));
    await mailZugang();
    const invoices = [];
    for (let i = 0; i < 12; i++) invoices.push(await rechnung({ externalSource: "abo", externalId: `70${i}` }));
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    if (vorher) for (const invoice of invoices) expect((await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).status).toBe(200);
    const alle = Promise.all(
      invoices.map(async (invoice) => {
        const r = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
        return ((await r.json()) as { versand: { status: string } }).versand.status;
      }),
    );
    const frist = new Promise<"haengt">((resolve) => setTimeout(() => resolve("haengt"), 20_000));
    expect(await Promise.race([alle, frist])).toEqual(Array(12).fill("gesendet"));
    expect(sent).toHaveLength(12);
  }

  it("ein Dienst sendet zwölf vorhandene Mahnungen zugleich: alle Antworten kommen, je Mahnung eine Mail", () => zwoelfZugleich(true), 90_000);

  it("ein Dienst mahnt zwölf Rechnungen zugleich mit senden: alle Antworten kommen, je Rechnung eine Mail", () => zwoelfZugleich(false), 90_000);

  it("scheitert die Transaktion der Sperre öfter, als Versände zugleich laufen dürfen (3), geht die nächste Mail trotzdem", async () => {
    const { db } = await import("../../db/index.ts");
    await mailZugang();
    const invoice = await rechnung({ externalSource: "abo", externalId: "7101" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    expect((await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).status).toBe(200);
    // Etwa ein Verbindungsabbruch, bevor die Sperre steht; der Platz für den Versand muss trotzdem frei werden
    const abbruch = vi.spyOn(db, "transaction").mockRejectedValue(new Error("Verbindung zur Datenbank verloren"));
    try {
      for (let i = 0; i < 4; i++) {
        const antwort = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
        // Wie beim Festschreiben: Die Mahnung steht, der Versand ist fehlgeschlagen und lässt sich wiederholen
        expect(await antwort.json()).toMatchObject({ gemahnt: false, versand: { status: "fehlgeschlagen" } });
      }
    } finally {
      abbruch.mockRestore();
    }
    expect(sent).toHaveLength(0);
    const antwort = request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true }).then(
      async (r) => ((await r.json()) as { versand: { status: string } }).versand.status,
    );
    const frist = new Promise<"haengt">((resolve) => setTimeout(() => resolve("haengt"), 10_000));
    expect(await Promise.race([antwort, frist])).toBe("gesendet");
    expect(sent).toHaveLength(1);
  }, 60_000);

  it("vom Mahnen ausgenommen (#4051): 422 mit Datum, auch für eine vorhandene Stufe; der Mahnstand nennt das Datum, nicht den Grund", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "4711" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    const pfad = `/rechnungen/${invoice.id}/mahnungen`;
    expect((await request(bearer, pfad, { level: 1 })).status).toBe(200);
    await mailZugang();
    await rechnungen.setDunningHold(actor, { invoiceId: invoice.id, until: "2026-10-31", reason: "Reklamation intern" }, "2026-10-15");

    for (const body of [{ level: 1 }, { level: 1, senden: true }, { level: 2 }]) {
      const antwort = await request(bearer, pfad, body);
      const json = await antwort.json();
      expect(antwort.status, JSON.stringify(body)).toBe(422);
      expect(json).toMatchObject({ error: { code: "unprocessable", message: expect.stringMatching(/bis 31\.10\.2026 vom Mahnen ausgenommen/) } });
      expect(JSON.stringify(json)).not.toContain("Reklamation intern");
    }
    expect(sent).toHaveLength(0);
    expect(await mahnungen(invoice.id)).toHaveLength(1);

    const stand = await (await request(bearer, pfad)).text();
    expect(JSON.parse(stand)).toMatchObject({ overdue: true, open: 2_380, holdUntil: "2026-10-31", nextLevel: null });
    expect(stand).not.toContain("Reklamation intern");
    const { RECHNUNGEN_TOOLS } = await import("../mcp/rechnungen.ts");
    const [ueberfaellig] = (await RECHNUNGEN_TOOLS[0]!.run({}, { today: "2026-10-15" } as never)) as Record<string, unknown>[];
    expect(ueberfaellig).toMatchObject({ nichtMahnenBis: "2026-10-31", naechsteStufe: null });
    expect(JSON.stringify(ueberfaellig)).not.toContain("Reklamation intern");

    vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
    expect(await (await request(bearer, pfad)).json()).toMatchObject({ holdUntil: null, nextLevel: 2 });
    expect((await request(bearer, pfad, { level: 2 })).status).toBe(200);
  }, 60_000);

  it("Ratenzahlung (#4065): die Mahnung fordert nur die fehlende Rate, die nächste verpasste beginnt wieder bei Stufe 1", async () => {
    const { id } = await rechnung({ externalSource: "abo", externalId: "1" });
    const { token: bearer } = await token(["rechnungen:mahnen", "uebersicht:lesen"]);
    // 23,80 € in zwei Raten
    await rechnungen.ratenzahlungVereinbaren(
      actor,
      {
        invoiceId: id,
        installments: [
          { dueDate: "2026-10-20", amount: 1_190 },
          { dueDate: "2026-11-20", amount: 1_190 },
        ],
      },
      "2026-10-15",
    );
    expect((await request(bearer, `/rechnungen/${id}/mahnungen`, { level: 1 })).status).toBe(422);
    const installments = (offen: number[], nr: number, dueDate: string) => ({
      agreedOn: "2026-10-15",
      invoiceDueDate: "2026-09-15",
      count: 2,
      next: { number: nr, dueDate, open: offen[nr - 1] },
    });
    expect(await (await request(bearer, `/rechnungen/${id}`)).json()).toMatchObject({
      listStatus: "offen",
      dueDate: "2026-10-20",
      installments: installments([1_190, 1_190], 1, "2026-10-20"),
    });

    vi.setSystemTime(new Date("2026-10-25T10:00:00Z"));
    expect(await (await request(bearer, `/rechnungen/${id}/mahnungen`)).json()).toMatchObject({
      overdue: true,
      open: 2_380,
      overdueAmount: 1_190,
      nextLevel: 1,
    });
    const erste = await (await request(bearer, `/rechnungen/${id}/mahnungen`, { level: 1 })).json();
    expect(erste).toMatchObject({ gemahnt: true, open: 1_190, total: 1_190 });
    // Die Einleitung spricht von der Rate, nicht davon, dass zur Rechnung noch nichts eingegangen sei
    expect(await sql`select intro from dunnings`).toEqual([{ intro: expect.stringContaining("die unten genannte Rate") }]);
    expect((await (await request(bearer, "/offene-posten")).json()).receivables.data).toMatchObject([
      { id, dueDate: "2026-10-20", gross: 1_190, open: 1_190, daysOverdue: 5, installment: { number: 1, count: 2 } },
      { id, dueDate: "2026-11-20", gross: 1_190, open: 1_190, daysOverdue: 0, installment: { number: 2, count: 2 } },
    ]);

    // Dasselbe beim KI-Assistenten
    const { RECHNUNGEN_TOOLS } = await import("../mcp/rechnungen.ts");
    const { UEBERSICHT_TOOLS } = await import("../mcp/uebersicht.ts");
    const werkzeug = (name: string, args = {}) =>
      [...RECHNUNGEN_TOOLS, ...UEBERSICHT_TOOLS].find((t) => t.name === name)!.run({ limit: 50, offset: 0, ...args }, { today: "2026-10-25" } as never);
    expect(await werkzeug("ueberfaellige_rechnungen")).toMatchObject([{ faellig: "2026-10-20", offen: 23.8, davonUeberfaellig: 11.9 }]);
    expect(await werkzeug("rechnungen")).toMatchObject({
      rechnungen: [{ faellig: "2026-10-20", ratenzahlung: { naechsteRate: "1 von 2", naechsteRateOffen: 11.9, faelligLautRechnung: "2026-09-15" } }],
    });
    expect(await werkzeug("offene_posten")).toMatchObject({ forderungen: { posten: [{ rate: "1 von 2" }, { rate: "2 von 2" }] } });

    // Ein Eingang über eine Rate wartet im Bankabgleich: nicht mahnen, obwohl er nicht den ganzen offenen Betrag hat
    const konto = await sql`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE89370400440532013000') returning id`;
    const eingang = async (betrag: number, datum: string) => {
      const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
        values (${konto[0]!.id}, ${`${datum}.csv`}, ${datum.padEnd(64, "0")}, 'camt', ${datum}, ${datum}, 1, 0) returning id`;
      const [tx] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${konto[0]!.id}, ${imp!.id}, ${datum}, ${betrag}, 'Mustermann', 'Rate', ${datum}) returning id`;
      return tx!.id as string;
    };
    const rate = await eingang(1_190, "2026-11-19");
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    expect((await request(bearer, `/rechnungen/${id}/mahnungen`, { level: 2 })).status).toBe(422);

    const bank = await import("../bank/index.ts");
    await bank.allocate(actor, { kind: "invoice", transactionId: rate, invoiceId: id, amount: 1_190 });
    expect(await (await request(bearer, `/rechnungen/${id}/mahnungen`)).json()).toMatchObject({ overdueAmount: 1_190, nextLevel: 1, waiting: false });
    const zweite = await (await request(bearer, `/rechnungen/${id}/mahnungen`, { level: 1 })).json();
    expect(zweite).toMatchObject({ gemahnt: true, open: 1_190 });
    expect(zweite.id).not.toBe(erste.id);
  });

  it("vorhandene Stufe nachträglich senden: nach Storno nichts mehr offen, 422 und keine Mail", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "4711" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    const ohneVersand = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 });
    expect(ohneVersand.status).toBe(200);
    await rechnungen.cancelInvoice(actor, invoice.id, "2026-10-15");
    await mailZugang();

    // Ein Dienst, der seinen Aufruf mit senden wiederholt, mahnt eine stornierte Rechnung nicht per Mail
    const nachStorno = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
    expect(nachStorno.status).toBe(422);
    expect(await nachStorno.json()).toMatchObject({ error: { code: "unprocessable", message: expect.stringMatching(/nichts offen/) } });
    expect(sent).toHaveLength(0);
    // Ohne senden bleibt der Aufruf wiederholbar und liefert die vorhandene Mahnung
    expect(await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).json()).toMatchObject({ gemahnt: false });
  }, 60_000);

  it("vorhandene Stufe nachträglich senden: nach Teilzahlung geht die Mail, nach voller Zahlung oder einer Korrektur nicht", async () => {
    const bank = await import("../bank/index.ts");
    const teil = await rechnung({ externalSource: "abo", externalId: "5001" });
    const voll = await rechnung({ externalSource: "abo", externalId: "5002" });
    const korrigiert = await rechnung({ externalSource: "abo", externalId: "5003" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    const mahnen = (id: string, senden: boolean) => request(bearer, `/rechnungen/${id}/mahnungen`, { level: 1, senden });
    const bar = (invoiceId: string, amount: number) =>
      bank.createCashInvoiceEntry(actor, { invoiceId, date: "2026-10-14", amount, text: "Barzahlung" }, "2026-10-15");
    for (const invoice of [teil, voll, korrigiert]) expect((await mahnen(invoice.id, false)).status).toBe(200);
    await mailZugang();

    // 23,80 € brutto: Nach 10,00 € ist noch etwas offen, die Mahnung geht wie in Haben
    await bar(teil.id, 1_000);
    expect(await (await mahnen(teil.id, true)).json()).toMatchObject({ gemahnt: false, versand: { status: "gesendet" } });
    expect(sent).toHaveLength(1);

    await bar(voll.id, 2_380);
    const nachZahlung = await mahnen(voll.id, true);
    expect(nachZahlung.status).toBe(422);
    expect(await nachZahlung.json()).toMatchObject({ error: { message: expect.stringMatching(/nichts offen/) } });

    // Die Hälfte ist bezahlt, eine Rechnungskorrektur in Haben über alle Positionen lässt nichts offen
    await bar(korrigiert.id, 1_190);
    const korrektur = await rechnungen.createCorrection(actor, korrigiert.id, "2026-10-15");
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const nachKorrektur = await mahnen(korrigiert.id, true);
    expect(nachKorrektur.status).toBe(422);
    expect(sent).toHaveLength(1);
  }, 60_000);

  /** Nicht zugeordneter Eingang auf dem Geschäftskonto */
  async function eingang(bookingDate: string, amount: number, purpose: string, konto = "Geschäftskonto") {
    const [account] = await sql`insert into bank_accounts (name, iban) values (${konto}, ${`DE${Math.random().toString().slice(2, 22)}`})
      on conflict do nothing returning id`;
    const accountId = account?.id ?? (await sql`select id from bank_accounts where name = ${konto}`)[0]!.id;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${accountId}, 'auszug.csv', ${`sha-${Math.random()}`}, 'dkb-csv', 1, 0) returning id`;
    const [tx] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${accountId}, ${imp!.id}, ${bookingDate}, ${amount}, 'Erika Mustermann', ${purpose}, ${`d-${Math.random()}`}) returning id`;
    return { accountId, id: tx!.id as string };
  }

  it("liegt ein passender Eingang im Bankabgleich (Rechnungsnummer oder offener Betrag), 422 und keine Mahnung", async () => {
    const nachNummer = await rechnung({ externalSource: "abo", externalId: "8001" });
    const nachBetrag = await rechnung({ externalSource: "abo", externalId: "8002" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    // Teilbetrag mit der Nummer in anderer Schreibweise; der Kunde hat gezahlt, Haben weiß es nur noch nicht
    await eingang("2026-10-12", 1_000, `Zahlung ${nachNummer.number!.replaceAll("-", " ")} Danke`);
    await eingang("2026-10-13", 2_380, "Abo Oktober");

    for (const invoice of [nachNummer, nachBetrag]) {
      const antwort = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 });
      expect(antwort.status).toBe(422);
      expect(await antwort.json()).toMatchObject({ error: { code: "unprocessable", message: expect.stringMatching(/Bankabgleich.*Keine Mahnung erstellt/) } });
    }
    expect(await sql`select id from dunnings`).toHaveLength(0);
  }, 60_000);

  it("kein passender Eingang: anderer Betrag ohne Nummer, Abgang, privat oder auf einem ausgeschlossenen Konto", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "8101" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    await eingang("2026-10-12", 1_999, "Abo Oktober");
    // Eine Nummer, in der die Rechnungsnummer nur steckt, nennt sie nicht
    await eingang("2026-10-12", 1_000, `Zahlung ${invoice.number}9`);
    // Abgänge zählen nicht
    await eingang("2026-10-12", -2_380, `Rückzahlung ${invoice.number}`);
    const privat = await eingang("2026-10-12", 2_380, `Rechnung ${invoice.number}`, "Privatkonto");
    await sql`update bank_accounts set purpose = 'privat' where id = ${privat.accountId}`;
    await sql`insert into bank_private_marks (transaction_id) values (${privat.id})`;
    const ausgeschlossen = await eingang("2026-10-12", 2_380, `Rechnung ${invoice.number}`, "Altes Konto");
    await sql`update bank_accounts set excluded_at = now() where id = ${ausgeschlossen.accountId}`;

    const antwort = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 });
    expect(antwort.status, JSON.stringify(await antwort.clone().json())).toBe(200);
  }, 60_000);

  it("vorhandene Stufe nachträglich senden, während ein passender Eingang wartet: 422 und keine Mail; ohne senden die vorhandene Mahnung", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "8201" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    const erste = await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).json();
    await mailZugang();
    await eingang("2026-10-14", 2_380, `RE ${invoice.number}`);

    const senden = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
    expect(senden.status).toBe(422);
    expect(await senden.json()).toMatchObject({ error: { message: expect.stringMatching(/Bankabgleich.*Keine Mahnung gesendet/) } });
    expect(sent).toHaveLength(0);
    expect(await (await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).json()).toMatchObject({ id: erste.id, gemahnt: false });
    // Die nächste Stufe entsteht ebenso nicht
    expect((await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 2 })).status).toBe(422);
    expect(await mahnungen(invoice.id)).toHaveLength(1);
  }, 60_000);

  it("nicht überfällig, bezahlt per Lastschrift oder ungültige Stufe: Rückfragen wie in Haben", async () => {
    const neu = await rechnung({ externalSource: "abo", externalId: "4712" }, "2026-10-10");
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    const frueh = await request(bearer, `/rechnungen/${neu.id}/mahnungen`, { level: 1 });
    expect(frueh.status).toBe(422);
    expect(await frueh.json()).toMatchObject({ error: { message: "Die Rechnung ist noch nicht fällig." } });
    expect((await request(bearer, `/rechnungen/${neu.id}/mahnungen`, { level: 4 })).status).toBe(400);
    expect((await request(bearer, `/rechnungen/${neu.id}/mahnungen`, {})).status).toBe(400);
    expect(await sql`select id from dunnings`).toHaveLength(0);
  });

  it("passend ist auch ein Eingang vor dem Rechnungsdatum", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "8301" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    // Ein Dienst, der im Voraus einzieht: die Zahlung kam, bevor die Rechnung entstand
    await eingang("2026-08-28", 2_380, "Abo September");
    expect((await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).status).toBe(422);
    expect(await sql`select id from dunnings`).toHaveLength(0);
  }, 60_000);

  it("passend ist auch ein Eingang mit dem Verwendungszweck der Rechnung, den nur übernommene Rechnungen haben", async () => {
    const bank = await import("../bank/index.ts");
    await eingang("2026-10-12", 500, "Teilzahlung ABO KD 4711 SEP");
    const rechnungMit = (paymentReference: string) => bank.eingangZurRechnungOffen({ number: "RE-2026-0999", paymentReference, open: 2_380 });
    expect(await rechnungMit("ABO-KD-4711-SEP")).toBe(true);
    expect(await rechnungMit("ABO-KD-4712-SEP")).toBe(false);
    expect(await rechnungMit("")).toBe(false);
  }, 60_000);

  it("eine vorhandene Stufe geht nicht mehr per Mail hinaus, wenn es schon eine höhere gibt oder ihre Frist abgelaufen ist", async () => {
    const hoeher = await rechnung({ externalSource: "abo", externalId: "9001" });
    const abgelaufen = await rechnung({ externalSource: "abo", externalId: "9002" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    expect((await request(bearer, `/rechnungen/${hoeher.id}/mahnungen`, { level: 1 })).status).toBe(200);
    expect((await request(bearer, `/rechnungen/${hoeher.id}/mahnungen`, { level: 2 })).status).toBe(200);
    const erste = await (await request(bearer, `/rechnungen/${abgelaufen.id}/mahnungen`, { level: 1 })).json();
    expect(erste.dueDate).toBe("2026-10-25");
    await mailZugang();

    const nachHoeherer = await request(bearer, `/rechnungen/${hoeher.id}/mahnungen`, { level: 1, senden: true });
    expect(nachHoeherer.status).toBe(422);
    expect(await nachHoeherer.json()).toMatchObject({ error: { message: expect.stringMatching(/1\. Mahnung/) } });
    vi.setSystemTime(new Date("2026-11-05T10:00:00Z"));
    const nachFrist = await request(bearer, `/rechnungen/${abgelaufen.id}/mahnungen`, { level: 1, senden: true });
    expect(nachFrist.status).toBe(422);
    expect(await nachFrist.json()).toMatchObject({ error: { message: expect.stringMatching(/Frist.*25\.10\.2026/) } });
    expect(sent).toHaveLength(0);
    // Ohne senden bleibt die Antwort die vorhandene Mahnung
    expect(await (await request(bearer, `/rechnungen/${abgelaufen.id}/mahnungen`, { level: 1 })).json()).toMatchObject({ id: erste.id, gemahnt: false });
  }, 60_000);

  it("vorhandene Stufe senden ohne E-Mail-Zugang: 422 wie bei einer neuen", async () => {
    const invoice = await rechnung({ externalSource: "abo", externalId: "9006" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    expect((await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1 })).status).toBe(200);
    const antwort = await request(bearer, `/rechnungen/${invoice.id}/mahnungen`, { level: 1, senden: true });
    expect(antwort.status).toBe(422);
    expect(await antwort.json()).toMatchObject({ error: { message: expect.stringMatching(/E-Mail-Zugang.*Keine Mahnung gesendet/) } });
  }, 60_000);

  it("Mahnstand einer nicht überfälligen Rechnung, PDF nur über den Pfad seiner Rechnung", async () => {
    const neu = await rechnung({ externalSource: "abo", externalId: "9003" }, "2026-10-10");
    const a = await rechnung({ externalSource: "abo", externalId: "9004" });
    const b = await rechnung({ externalSource: "abo", externalId: "9005" });
    const { token: bearer } = await token(["rechnungen:mahnen"]);
    expect(await (await request(bearer, `/rechnungen/${neu.id}/mahnungen`)).json()).toMatchObject({
      overdue: false,
      nextLevel: null,
      waiting: false,
      data: [],
    });
    const m = await (await request(bearer, `/rechnungen/${a.id}/mahnungen`, { level: 1 })).json();
    expect((await request(bearer, `/rechnungen/${b.id}/mahnungen/${m.id}/pdf`)).status).toBe(404);
    expect((await request(bearer, `/rechnungen/${a.id}/mahnungen/${m.id}/pdf`)).status).toBe(200);
  }, 60_000);
});
