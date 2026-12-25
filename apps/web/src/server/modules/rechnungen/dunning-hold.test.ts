import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * „Nicht mahnen bis“ (#4051): Bis einschließlich des Datums lässt sich die Rechnung weder mahnen noch eine Mahnung
 * versenden; offen und überfällig bleibt sie, gebucht wird nichts.
 */
describe.skipIf(!testDatabaseUrl)("Vom Mahnen ausnehmen (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let invoiceId: string;
  let contactId: string;
  const actor = "test-user";
  const bis = "2026-10-31";

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate dunning_holds, dunnings, audit_log, audit_chain, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, dunning)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank',
              '{"baseRate": 127, "fees": {"1": 0, "2": 500, "3": 1000}, "deadlineDays": 10}'::jsonb)`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "10001",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "rechnung@nordwerk.example",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
    // fällig am 15.09.2026
    invoiceId = (await rechnungen.finalizeInvoice(actor, (await entwurf()).id, kleinunternehmerStand)).id;
  }, 30_000);

  const entwurf = () =>
    rechnungen.createDraft(actor, {
      contactId,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });

  const ausnehmen = (until = bis, today = "2026-10-15", reason = "Reklamation") => rechnungen.setDunningHold(actor, { invoiceId, until, reason }, today);

  const mahnung = (today: string) =>
    rechnungen.createDunning(
      actor,
      { invoiceId, level: 1, dueDate: "2026-12-01", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
      today,
    );

  it("bleibt offen und überfällig, mit Grund und Datum", async () => {
    await ausnehmen(bis, "2026-10-15", "  Zahlung zugesagt ");

    const [overdue] = await rechnungen.overdueInvoices("2026-10-15");
    expect(overdue).toMatchObject({ id: invoiceId, listStatus: "ueberfaellig", open: 119_000, hold: { until: bis, reason: "Zahlung zugesagt" } });
  });

  it("lässt bis einschließlich des Datums weder Vorschlag noch Entwurf, Vorschau oder Mahnung zu", async () => {
    const { design } = (await rechnungen.dunningDraft(invoiceId, "2026-10-15"))!;
    await ausnehmen();
    const meldung = /bis 31\.10\.2026 vom Mahnen ausgenommen/;
    const input = { invoiceId, level: 1 as const, dueDate: "2026-12-01", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" };

    for (const today of ["2026-10-15", bis]) {
      await expect(rechnungen.dunningDraft(invoiceId, today)).rejects.toThrow(meldung);
      await expect(rechnungen.dunningDraftPdf(input, today)).rejects.toThrow(meldung);
      await expect(rechnungen.dunningPreview({ ...input, design }, today)).rejects.toThrow(meldung);
      await expect(mahnung(today)).rejects.toThrow(meldung);
    }
    expect(await sql`select id from dunnings`).toHaveLength(0);
  });

  it("ist am Tag nach dem Datum ohne Zutun wieder mahnbar", async () => {
    await ausnehmen();

    const [overdue] = await rechnungen.overdueInvoices("2026-11-01");
    expect(overdue!.hold).toBeNull();
    expect(await mahnung("2026-11-01")).toMatchObject({ level: 1 });
  });

  it("aufheben geht jederzeit", async () => {
    await ausnehmen();
    await rechnungen.liftDunningHold(actor, invoiceId);

    expect((await rechnungen.overdueInvoices("2026-10-15"))[0]!.hold).toBeNull();
    expect(await mahnung("2026-10-15")).toMatchObject({ level: 1 });
  });

  it("verschickt auch eine vorhandene Mahnung nicht", async () => {
    const vorhanden = await mahnung("2026-10-15");
    await ausnehmen();

    await expect(
      rechnungen.sendDunningMail(
        actor,
        vorhanden.id,
        { to: "rechnung@nordwerk.example", subject: "Mahnung", body: "Text", copyToMe: false, ansprechpartnerCopy: false },
        "2026-10-15",
      ),
    ).rejects.toThrow(/bis 31\.10\.2026 vom Mahnen ausgenommen/);
  });

  it("Setzen, Ändern und Aufheben stehen im Änderungsprotokoll, gebucht wird nichts", async () => {
    const buchungen = () => sql`select * from journal_entries order by id`;
    const vorher = await buchungen();

    await ausnehmen();
    await ausnehmen("2026-11-15");
    await rechnungen.liftDunningHold(actor, invoiceId);

    const protokoll = await sql`select actor, action from audit_log where table_name = 'dunning_holds' order by seq`;
    expect(protokoll.map((e) => e.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(protokoll.every((e) => e.actor === actor)).toBe(true);
    expect(await buchungen()).toEqual(vorher);
  });

  it("ändert und hebt nur die Ausnahme der genannten Rechnung auf", async () => {
    const andere = (await rechnungen.finalizeInvoice(actor, (await entwurf()).id, kleinunternehmerStand)).id;
    await ausnehmen();
    await rechnungen.setDunningHold(actor, { invoiceId: andere, until: "2026-12-24", reason: "Ratenzahlung" }, "2026-10-15");
    const ausnahmen = async () => new Map((await rechnungen.overdueInvoices("2026-10-15")).map((i) => [i.id, i.hold]));

    await ausnehmen("2026-11-15", "2026-10-15", "Zahlung zugesagt");
    expect((await ausnahmen()).get(invoiceId)).toEqual({ until: "2026-11-15", reason: "Zahlung zugesagt" });
    expect((await ausnahmen()).get(andere)).toEqual({ until: "2026-12-24", reason: "Ratenzahlung" });

    await rechnungen.liftDunningHold(actor, invoiceId);
    expect((await ausnahmen()).get(invoiceId)).toBeNull();
    expect((await ausnahmen()).get(andere)).toEqual({ until: "2026-12-24", reason: "Ratenzahlung" });
  });

  it("nimmt auch nur für heute aus", async () => {
    await ausnehmen("2026-10-15");
    await expect(mahnung("2026-10-15")).rejects.toThrow(/bis 15\.10\.2026 vom Mahnen ausgenommen/);
  });

  describe("gleichzeitig, während die Rechnung gesperrt ist", () => {
    const wartend = (anzahl: number) =>
      vi.waitFor(async () => {
        const [row] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        expect(row!.n).toBe(anzahl);
      });
    const ergebnis = (aufruf: Promise<unknown>) =>
      aufruf.then(
        () => "gelungen",
        (error: unknown) => (error as Error).message,
      );

    /** Beide Aufrufe haben den alten Stand gelesen und warten in dieser Reihenfolge auf die Rechnung */
    async function nacheinander(erst: () => Promise<unknown>, dann: () => Promise<unknown>) {
      const laufend: Promise<string>[] = [];
      await sql.begin(async (tx) => {
        await tx`select id from invoices where id = ${invoiceId} for update`;
        laufend.push(ergebnis(erst()));
        await wartend(1);
        laufend.push(ergebnis(dann()));
        await wartend(2);
      });
      return Promise.all(laufend);
    }

    it("mahnt nicht, wenn die Ausnahme zuerst kommt", async () => {
      expect(
        await nacheinander(
          () => ausnehmen(),
          () => mahnung("2026-10-15"),
        ),
      ).toEqual(["gelungen", "Diese Rechnung ist bis 31.10.2026 vom Mahnen ausgenommen."]);
      expect(await sql`select id from dunnings`).toHaveLength(0);
    });

    it("nimmt eine Rechnung nicht aus, die eben bezahlt wurde", async () => {
      const bank = await import("../bank/index.ts");
      const zahlung = () => bank.createCashInvoiceEntry(actor, { invoiceId, date: "2026-10-03", amount: 119_000, text: "Barzahlung" }, "2026-10-15");
      expect(await nacheinander(zahlung, () => ausnehmen())).toEqual(["gelungen", "Für diese Rechnung ist nichts offen."]);
      expect(await sql`select id from dunning_holds`).toHaveLength(0);
    });
  });

  it("weist ein vergangenes Datum, einen leeren Grund und Rechnungen ohne offenen Betrag ab", async () => {
    await expect(ausnehmen("2026-10-14")).rejects.toThrow(/Vergangenheit/);
    await expect(ausnehmen(bis, "2026-10-15", "   ")).rejects.toThrow();
    const offen = await entwurf();
    await expect(rechnungen.setDunningHold(actor, { invoiceId: offen.id, until: bis, reason: "Reklamation" }, "2026-10-15")).rejects.toThrow(/nicht gefunden/);
    await rechnungen.cancelInvoice(actor, invoiceId, "2026-10-15");
    await expect(ausnehmen()).rejects.toThrow(/nichts offen/);
    expect(await sql`select * from dunning_holds`).toHaveLength(0);
  });
});
