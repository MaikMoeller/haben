import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { letzteStufe, nextLevel } from "./mahnstufe.ts";

/*
 * Ratenzahlung (#4065), Randfälle: Mahnstufe nach dem Aufheben, einer zurückgenommenen Zahlung und aus dem Altbestand, offene
 * Korrektur, Stichtag und Versand des Schreibens. Während der Vereinbarung beginnt eine verpasste Rate wieder mit der
 * Zahlungserinnerung; zählen danach die früheren Mahnungen wieder mit, ist die neueste nicht mehr die höchste.
 */

describe("Mahnstufe aus der bisherigen Buchhaltung (#4065)", () => {
  it("zählt bei einer Ratenzahlung nicht: Die verpasste Rate ist eine neue Forderung", () => {
    const vorher = new Map([["r1", { level: 2 as const, sourceLevel: 2, source: "sevdesk", date: "2026-08-20", dueDate: null, fileId: null }]]);
    const stufe = (raten: Parameters<typeof letzteStufe>[0]["raten"]) => {
      const { hoechste, before } = letzteStufe({ id: "r1", dueDate: "2026-11-02", raten }, [], vorher);
      return nextLevel(hoechste as undefined, before);
    };
    expect(stufe(null)).toBe(3);
    expect(stufe({ agreedOn: "2026-10-15", calledOn: null, faelligLautRechnung: "2026-08-01", stand: [] })).toBe(1);
  });
});

describe.skipIf(!testDatabaseUrl)("Ratenzahlung, Randfälle (Postgres, #4065)", () => {
  let rechnungen: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let mail: typeof import("../mail/mail.ts");
  let sql: postgres.Sql;
  let konto: string;
  let kunde: string;
  let invoiceId: string;
  let sent: { to?: unknown; subject?: unknown; text?: unknown; attachments?: { filename?: string; content?: Uint8Array; contentType?: string }[] }[] = [];
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    bank = await import("../bank/index.ts");
    mail = await import("../mail/mail.ts");
    mail.setMailTransportForTests(() => ({
      sendMail: async (message) => {
        sent.push(message as never);
        return {};
      },
    }));
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    sent = [];
    await leeren(sql)`truncate mail_log, mail_settings, installment_plans, dunning_holds, dunnings, audit_log, audit_chain, invoice_settlements, write_offs,
      allocations, bank_manual_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, dunning)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000',
              'COBADEFFXXX', 'Commerzbank', '{"baseRate": 127, "fees": {"1": 0, "2": 500, "3": 1000}, "deadlineDays": 10}'::jsonb)`;
    kunde = (
      await sql<{ id: string }[]>`insert into contacts (name, strasse, plz, ort, land)
      values ('Nordwerk Software GmbH', 'Hafenstraße 5', '20457', 'Hamburg', 'DE') returning id`
    )[0]!.id;
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" })).id;
    // 1.190,00 € brutto, fällig am 15.09.2026
    const draft = await rechnungen.createDraft(actor, {
      contactId: kunde,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    } as never);
    invoiceId = (await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
  }, 120_000);

  const RATEN = [
    { dueDate: "2026-11-02", amount: 50_000 },
    { dueDate: "2026-12-01", amount: 50_000 },
    { dueDate: "2027-01-04", amount: 19_000 },
  ];
  const vereinbaren = (installments = RATEN) => rechnungen.ratenzahlungVereinbaren(actor, { invoiceId, installments }, "2026-10-15");
  /** Zwei Raten zu 500,00 € und 690,00 € */
  const ZWEI_RATEN = [
    { dueDate: "2026-11-02", amount: 50_000 },
    { dueDate: "2026-12-01", amount: 69_000 },
  ];
  const mahnen = (today: string, level: 1 | 2 | 3, felder: Record<string, unknown> = {}) =>
    rechnungen.createDunning(
      actor,
      { invoiceId, level, dueDate: "2027-12-01", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "", ...felder },
      today,
    );
  const rateBezahlen = (bookingDate: string) =>
    bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate,
      amount: 50_000,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Rate 1",
      ziel: { kind: "invoice", invoiceId },
    });

  const mailEinrichten = (templates?: Record<string, { subject: string; body: string }>) =>
    mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "test",
      password: "testpasswort",
      fromAddress: "rechnung@example.com",
      reminderTo: "inhaber@example.com",
      remindersEnabled: false,
      reminderDays: [],
      ...(templates ? { templates } : {}),
    } as never);

  /** Rechnungskorrektur über den Nettobetrag, nicht verrechnet */
  const korrigieren = async (issueDate: string, unitPrice: number) => {
    const korrektur = await rechnungen.createCorrection(actor, invoiceId, issueDate);
    await rechnungen.updateDraft(actor, korrektur.id, {
      contactId: kunde,
      issueDate,
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 0,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: -1000, unit: "Psch.", unitPrice, taxRate: 1900 }],
    } as never);
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
  };

  it("lässt sich nicht vereinbaren, solange eine Rechnungskorrektur offen ist", async () => {
    await korrigieren("2026-10-05", 10_000);
    expect((await rechnungen.ratenzahlungVorschlag(invoiceId, "2026-10-15"))!.problem).toContain("noch eine Korrektur offen");
    await expect(vereinbaren()).rejects.toThrow("noch eine Korrektur offen");
    expect(await sql`select id from installment_plans`).toHaveLength(0);
  });

  it("lässt sich für den letzten Cent nicht vereinbaren und sagt warum", async () => {
    const zahlen = (amount: number, bookingDate: string) =>
      bank.umsatzEintragen(actor, {
        id: crypto.randomUUID(),
        bankAccountId: konto,
        bookingDate,
        amount,
        counterpartyName: "Nordwerk Software GmbH",
        purpose: "Teilzahlung",
        ziel: { kind: "invoice", invoiceId },
      });
    await zahlen(118_998, "2026-10-01");
    expect(await rechnungen.ratenzahlungVorschlag(invoiceId, "2026-10-15")).toMatchObject({ open: 2, problem: null });
    await zahlen(1, "2026-10-02");
    const grund = "Offen ist nur noch ein Cent, der lässt sich nicht auf Raten verteilen.";
    expect((await rechnungen.ratenzahlungVorschlag(invoiceId, "2026-10-15"))!.problem).toBe(grund);
    await expect(vereinbaren([{ dueDate: "2026-11-02", amount: 1 }])).rejects.toThrow(grund);
  });

  it("kennt an einem Stichtag vor „Rest fällig stellen“ noch die vereinbarten Termine", async () => {
    await vereinbaren();
    await rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-20");
    const termine = async (stichtag: string) =>
      (await rechnungen.listInvoices(stichtag, invoiceId, undefined, stichtag))[0]!.raten!.stand.map((r) => r.dueDate);
    expect(await termine("2026-11-19")).toEqual(["2026-11-02", "2026-12-01", "2027-01-04"]);
    expect(await termine("2026-11-20")).toEqual(["2026-11-02", "2026-11-20", "2026-11-20"]);
  });

  it("nennt in der Mail zur Mahnung nach „Rest fällig stellen“ den Tag, an dem der Rest fällig wurde", async () => {
    await mailEinrichten({ "mahnung:de": { subject: "Mahnung", body: "Fällig war der {faellig}." } });
    await vereinbaren();
    await rateBezahlen("2026-11-02");
    await rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-20");
    const { id, open } = await mahnen("2026-11-25", 1);
    expect(open).toBe(69_000);
    expect((await rechnungen.dunningMailDraft(id)).body).toBe("Fällig war der 20.11.2026.");
  });

  it("schickt die Vereinbarung mit dem gespeicherten Schreiben und führt sie im Versand der Rechnung", async () => {
    await mailEinrichten();
    const { id } = await vereinbaren();
    const schreiben = (await rechnungen.loadRatenzahlungPdf(id))!;

    const ergebnis = await rechnungen.sendRatenzahlungMail(actor, id, { to: "kunde@example.com", subject: "Raten", body: "Anbei die Vereinbarung." });
    expect(ergebnis).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "kunde@example.com", subject: "Raten" });
    expect(sent[0]!.attachments!.map((a) => [a.filename, a.contentType])).toEqual([[schreiben.filename, "application/pdf"]]);
    expect(Buffer.from(sent[0]!.attachments![0]!.content!).equals(Buffer.from(schreiben.pdf))).toBe(true);
    expect(await rechnungen.mailsForInvoice(invoiceId)).toMatchObject([
      { kind: "ratenzahlung", recipient: "kunde@example.com", ok: true, attachments: [schreiben.filename], dunningId: null },
    ]);
  });

  it("geht nach dem Aufheben mit der letzten Mahnung weiter, wenn die 1. Mahnung schon vor der Vereinbarung kam", async () => {
    await mahnen("2026-09-20", 1);
    await mahnen("2026-10-05", 2);
    await vereinbaren(ZWEI_RATEN);
    // Die erste Rate bleibt aus: neue Forderung, wieder die Zahlungserinnerung
    await mahnen("2026-11-10", 1);
    await rechnungen.ratenzahlungAufheben(actor, invoiceId, "2026-11-20");

    // Wieder gilt die ganze Rechnung ab dem 15.09.; sie war schon bei der 1. Mahnung
    expect((await rechnungen.overdueInvoices("2026-11-25"))[0]).toMatchObject({ dueDate: "2026-09-15", raten: null, nextLevel: 3 });
    expect((await rechnungen.dunningDraft(invoiceId, "2026-11-25"))!.level).toBe(3);
    await expect(mahnen("2026-11-25", 2)).rejects.toThrow("Als Nächstes folgt „Letzte Mahnung“");
  });

  it("beginnt an der Rechnung wie im Mahnwesen von vorn, wenn eine offene Korrektur die gemahnte Rate deckt", async () => {
    await vereinbaren(ZWEI_RATEN);
    const schonGemahnt = async (today: string) => rechnungen.schonGemahnt(invoiceId, await rechnungen.dunningsFor([invoiceId]), today);
    expect(await schonGemahnt("2026-11-10")).toBe(false);
    await mahnen("2026-11-10", 1);
    expect(await schonGemahnt("2026-11-20")).toBe(true);
    // 500,00 € brutto, genau die erste Rate
    await korrigieren("2026-11-25", 42_017);

    expect((await rechnungen.overdueInvoices("2026-12-05"))[0]).toMatchObject({ dueDate: "2026-12-01", faellig: { betrag: 69_000 }, nextLevel: 1 });
    expect(await schonGemahnt("2026-12-05")).toBe(false);
  });

  it("geht bei der ersten Rate dort weiter, wo sie war, wenn ihre Zahlung zurückgenommen wird", async () => {
    await vereinbaren(ZWEI_RATEN);
    await mahnen("2026-11-10", 1);
    await mahnen("2026-11-20", 2);
    await rateBezahlen("2026-11-28");
    // Die zweite Rate bleibt aus: Zahlungserinnerung
    expect(await mahnen("2026-12-05", 1)).toMatchObject({ level: 1, open: 69_000 });
    const [zuordnung] = await sql<{ id: string }[]>`select id from allocations`;
    await bank.reverseAllocation(actor, zuordnung!.id, "2026-12-10");

    expect((await rechnungen.overdueInvoices("2026-12-15"))[0]).toMatchObject({ dueDate: "2026-11-02", faellig: { betrag: 119_000 }, nextLevel: 3 });
  });
});
