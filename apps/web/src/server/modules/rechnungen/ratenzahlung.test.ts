import type { DunningDocument, RatenzahlungDocument } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitEinerVerbindung } from "../../test-db-verbindung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { ratenHindernis } from "./ratenzahlung-aendern.ts";

const gesetzt = vi.hoisted(() => ({ mahnungen: [] as DunningDocument[], ratenzahlungen: [] as RatenzahlungDocument[] }));
vi.mock("@haben/dokumente", async (importOriginal) => {
  const original = await importOriginal<typeof import("@haben/dokumente")>();
  return {
    ...original,
    buildDunningPdf: (doc: DunningDocument) => {
      gesetzt.mahnungen.push(doc);
      return original.buildDunningPdf(doc);
    },
    buildRatenzahlungPdf: (doc: RatenzahlungDocument) => {
      gesetzt.ratenzahlungen.push(doc);
      return original.buildRatenzahlungPdf(doc);
    },
  };
});

describe("Ratenzahlung möglich? (#4065)", () => {
  const offen = { status: "final", currency: "EUR", factoring: null, paymentMethod: "ueberweisung", documentType: null } as const;

  it("nur in Euro und nur, wenn der Kunde an uns überweist", () => {
    expect(ratenHindernis(offen)).toBeNull();
    expect(ratenHindernis({ ...offen, currency: "CHF" })).toContain("CHF");
    expect(ratenHindernis({ ...offen, paymentMethod: "lastschrift" })).toContain("Lastschrift");
    expect(ratenHindernis({ ...offen, factoring: { name: "Factor AG", iban: "DE89370400440532013000", notice: "" } })).toContain("abgetreten");
    expect(ratenHindernis({ ...offen, paymentMethod: "bereits_bezahlt" })).toContain("bereits bezahlt");
    expect(ratenHindernis({ ...offen, status: "draft" })).toContain("festgeschrieben");
  });
});

/*
 * Ratenzahlung (#4065): Fällig und mahnbar ist nur, was bis heute an Raten fehlt. Rechnung, Buchungen und Voranmeldung
 * ändern sich durch die Vereinbarung nicht.
 */
describe.skipIf(!testDatabaseUrl)("Ratenzahlung (Postgres, #4065)", () => {
  let rechnungen: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let sql: postgres.Sql;
  let kunde: string;
  let konto: string;
  let invoiceId: string;
  const actor = "test-user";
  /** Vereinbart, als die Rechnung schon überfällig ist */
  const VEREINBART = "2026-10-15";
  const RATEN = ["2026-11-02", "2026-12-01", "2027-01-04", "2027-02-01", "2027-03-01", "2027-04-01"].map((dueDate) => ({ dueDate, amount: 40_000 }));

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    bank = await import("../bank/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vat = await import("../umsatzsteuer/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function aufbauen(firma: { kontenrahmen: string; versteuerung: string } = { kontenrahmen: "SKR03", versteuerung: "ist" }) {
    await leeren(sql)`truncate mail_settings, installment_plans, dunning_holds, dunnings, audit_log, audit_chain, invoice_settlements, write_offs, allocations,
      bank_manual_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, dunning, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank',
              '{"baseRate": 127, "fees": {"1": 0, "2": 500, "3": 1000}, "deadlineDays": 10}'::jsonb, ${firma.kontenrahmen}, ${firma.versteuerung})`;
    kunde = (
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
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" })).id;
    // 2.400,00 € brutto, fällig am 15.09.2026
    invoiceId = (await rechnung()).id;
  }

  beforeEach(async () => {
    gesetzt.mahnungen.length = 0;
    gesetzt.ratenzahlungen.length = 0;
    await aufbauen();
  }, 30_000);

  const entwurf = (felder: Record<string, unknown> = {}) =>
    rechnungen.createDraft(actor, {
      contactId: kunde,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 201_681, taxRate: 1900 }],
      ...felder,
    } as never);
  const rechnung = async (felder: Record<string, unknown> = {}) => rechnungen.finalizeInvoice(actor, (await entwurf(felder)).id, kleinunternehmerStand);

  const zahlung = (amount: number, bookingDate: string, id = invoiceId) =>
    bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate,
      amount,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Rate",
      ziel: { kind: "invoice", invoiceId: id },
    });

  const vereinbaren = (installments = RATEN, id = invoiceId, today = VEREINBART) =>
    rechnungen.ratenzahlungVereinbaren(actor, { invoiceId: id, installments }, today);
  const inDerListe = async (today: string, id = invoiceId) => (await rechnungen.listInvoices(today, id))[0]!;
  const mahnung = (today: string, level: 1 | 2 | 3 = 1, felder: Record<string, unknown> = {}) =>
    rechnungen.createDunning(
      actor,
      { invoiceId, level, dueDate: "2027-12-01", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "", ...felder },
      today,
    );

  describe("Fälligkeit", () => {
    it("ist vor dem ersten Termin weder überfällig noch mahnbar, obwohl die Frist der Rechnung vorbei ist", async () => {
      expect(await inDerListe(VEREINBART)).toMatchObject({ listStatus: "ueberfaellig", dueDate: "2026-09-15", raten: null });
      await vereinbaren();

      for (const today of [VEREINBART, "2026-11-02"]) {
        expect(await inDerListe(today)).toMatchObject({
          listStatus: "offen",
          dueDate: "2026-11-02",
          open: 240_000,
          raten: { faelligLautRechnung: "2026-09-15" },
        });
        expect(await rechnungen.overdueInvoices(today)).toEqual([]);
        await expect(mahnung(today)).rejects.toThrow("Die nächste Rate ist erst am 02.11.2026 fällig.");
      }
      expect((await rechnungen.invoiceSummary(VEREINBART)).overdueCount).toBe(0);
    });

    it("rückt mit jeder bezahlten Rate weiter, auch bei zu wenig oder zu viel", async () => {
      await vereinbaren();
      await zahlung(40_000, "2026-10-30");
      expect(await inDerListe("2026-11-05")).toMatchObject({ listStatus: "teilbezahlt", dueDate: "2026-12-01", open: 200_000 });

      await zahlung(30_000, "2026-11-28");
      expect(await inDerListe("2026-12-02")).toMatchObject({ listStatus: "ueberfaellig", dueDate: "2026-12-01", open: 170_000 });

      await zahlung(60_000, "2026-12-03");
      expect(await inDerListe("2026-12-04")).toMatchObject({ listStatus: "teilbezahlt", dueDate: "2027-02-01", open: 110_000 });

      await zahlung(110_000, "2026-12-05");
      expect(await inDerListe("2027-05-01")).toMatchObject({ listStatus: "bezahlt", dueDate: "2026-09-15", open: 0 });
    });

    it("nennt in der Übersicht offener Rechnungen die erste offene Rate und den ganzen offenen Betrag (#4060)", async () => {
      await vereinbaren();
      await zahlung(40_000, "2026-10-30");
      const zeile = async (today: string) => (await rechnungen.offeneRechnungen(kunde, today))!.rechnungen;

      expect(await zeile("2026-12-01")).toMatchObject([{ dueDate: "2026-12-01", open: 200_000, ueberfaellig: false }]);
      expect(await zeile("2026-12-02")).toMatchObject([{ dueDate: "2026-12-01", open: 200_000, ueberfaellig: true }]);
    });

    it("stellt mit „Rest fällig stellen“ alles Offene fällig, nicht von selbst", async () => {
      await vereinbaren();
      expect((await rechnungen.overdueInvoices("2026-11-10"))[0]).toMatchObject({ open: 240_000, faellig: { betrag: 40_000 } });

      await rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-10");
      expect((await rechnungen.overdueInvoices("2026-11-11"))[0]).toMatchObject({ dueDate: "2026-11-02", faellig: { betrag: 240_000 } });
      await expect(rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-12")).rejects.toThrow("Es steht keine spätere Rate mehr aus.");
    });

    it("gilt nach dem Aufheben wieder wie auf der Rechnung", async () => {
      await vereinbaren();
      await rechnungen.ratenzahlungAufheben(actor, invoiceId, VEREINBART);

      expect(await inDerListe(VEREINBART)).toMatchObject({ listStatus: "ueberfaellig", dueDate: "2026-09-15", raten: null });
      expect((await rechnungen.overdueInvoices(VEREINBART))[0]).toMatchObject({ faellig: { betrag: 240_000 } });
      // Danach lässt sich neu vereinbaren
      await vereinbaren(RATEN.slice(0, 2).map((r) => ({ ...r, amount: 120_000 })));
      expect(await inDerListe(VEREINBART)).toMatchObject({ dueDate: "2026-11-02" });
    });

    it("zählt an einem Stichtag vor der Vereinbarung nicht", async () => {
      await vereinbaren();
      const [damals] = await rechnungen.listInvoices("2026-09-30", invoiceId, undefined, "2026-09-30");
      expect(damals).toMatchObject({ listStatus: "ueberfaellig", dueDate: "2026-09-15", raten: null });
    });

    it("zählt an einem Stichtag vor dem Aufheben noch", async () => {
      await vereinbaren();
      await rechnungen.ratenzahlungAufheben(actor, invoiceId, "2026-11-20");
      const am = async (stichtag: string) => (await rechnungen.listInvoices(stichtag, invoiceId, undefined, stichtag))[0]!;
      expect(await am("2026-11-19")).toMatchObject({ dueDate: "2026-11-02", raten: { agreedOn: VEREINBART } });
      expect(await am("2026-11-20")).toMatchObject({ dueDate: "2026-09-15", raten: null });
    });
  });

  describe("Mahnen", () => {
    it("fordert nur die fehlenden Raten, einzeln genannt und je Rate verzinst", async () => {
      await vereinbaren();
      await zahlung(10_000, "2026-10-30");

      const { open, interest, interestDays, total } = await mahnung("2026-12-11", 1, { interest: "geschaeftskunde", fee: 250 });
      // 300 € seit dem 02.11. (39 Tage), 400 € seit dem 01.12. (10 Tage) zu 10,27 %
      const zinsen = Math.round((30_000 * 1027 * 39) / 3_650_000) + Math.round((40_000 * 1027 * 10) / 3_650_000);
      expect({ open, interest, interestDays, total }).toEqual({ open: 70_000, interest: zinsen, interestDays: 39, total: 70_000 + 250 + zinsen });
      expect(gesetzt.mahnungen[0]!.raten).toEqual([
        { nr: 1, von: 6, dueDate: "2026-11-02", vereinbart: "2026-11-02", open: 30_000 },
        { nr: 2, von: 6, dueDate: "2026-12-01", vereinbart: "2026-12-01", open: 40_000 },
      ]);
    });

    it("schlägt im Formular Betrag, Fälligkeit und Text der fehlenden Raten vor", async () => {
      await vereinbaren();
      const vorschlag = (await rechnungen.dunningDraft(invoiceId, "2026-11-10"))!;
      expect(vorschlag).toMatchObject({ level: 1, invoice: { open: 40_000, dueDate: "2026-11-02", raten: [{ nr: 1, open: 40_000 }] } });
      expect(vorschlag.texts[1].intro).toContain("Rate");
    });

    it("steigt bei derselben Rate und beginnt bei der nächsten verpassten wieder mit der Zahlungserinnerung", async () => {
      await vereinbaren();
      expect(await mahnung("2026-11-10")).toMatchObject({ level: 1, open: 40_000 });
      expect((await rechnungen.overdueInvoices("2026-11-25"))[0]).toMatchObject({ nextLevel: 2, lastDunning: { level: 1 } });
      await expect(mahnung("2026-11-25", 1)).rejects.toThrow("Als Nächstes folgt");

      await zahlung(40_000, "2026-11-28");
      expect(await rechnungen.overdueInvoices("2026-11-29")).toEqual([]);
      expect((await rechnungen.overdueInvoices("2026-12-02"))[0]).toMatchObject({
        nextLevel: 1,
        lastDunning: null,
        waiting: false,
        faellig: { betrag: 40_000 },
      });
      expect(await mahnung("2026-12-02")).toMatchObject({ level: 1, open: 40_000 });
    });

    it("rechnet eine offene Korrektur auf die ersten Raten an", async () => {
      await vereinbaren();
      const korrektur = await rechnungen.createCorrection(actor, invoiceId, "2026-11-05");
      await rechnungen.updateDraft(actor, korrektur.id, {
        contactId: kunde,
        issueDate: "2026-11-05",
        serviceFrom: null,
        serviceTo: "2026-09-01",
        paymentTermDays: 0,
        format: "zugferd",
        note: "",
        lines: [{ description: "Beratung", quantity: -1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
      } as never);
      await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);

      expect((await rechnungen.overdueInvoices("2026-11-10"))[0]).toMatchObject({ faellig: { betrag: 40_000 - 11_900 } });
    });
  });

  describe("Anzeige außerhalb der Rechnungsliste", () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
      await vereinbaren();
      await mahnung("2026-11-10");
      await zahlung(40_000, "2026-11-20");
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("nennt auf der Kontaktseite die verpasste Rate, nicht den ganzen Rest", async () => {
      const { contactHistory } = await import("../archiv/index.ts");
      const { sales } = await contactHistory(kunde, "2026-12-02");
      expect(sales.rows).toMatchObject([{ statusFacts: { listStatus: "ueberfaellig", raten: { stand: [{ open: 0 }, { open: 40_000 }, {}, {}, {}, {}] } } }]);
    });

    it("nennt in der Schnellsuche die verpasste Rate und keine Mahnung zu einer schon bezahlten", async () => {
      const { hits } = await rechnungen.searchInvoices({ id: invoiceId }, { includeDrafts: false });
      expect(hits).toMatchObject([{ listStatus: "ueberfaellig", raten: { stand: [{ open: 0 }, { open: 40_000 }, {}, {}, {}, {}] }, dunning: null }]);
      await mahnung("2026-12-02");
      expect((await rechnungen.searchInvoices({ id: invoiceId }, { includeDrafts: false })).hits).toMatchObject([{ dunning: { level: 1 } }]);
    });
  });

  describe("Ausbuchen und Stornieren", () => {
    it("füllt mit einer Ausbuchung die Raten der Reihe nach", async () => {
      await vereinbaren();
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId, date: "2026-11-20", amount: 60_000 });
      expect(await inDerListe("2026-12-02")).toMatchObject({ dueDate: "2026-12-01", open: 180_000 });
      expect((await rechnungen.overdueInvoices("2026-12-02"))[0]).toMatchObject({ faellig: { betrag: 20_000 } });
    });

    it("fordert nach dem Storno keine Rate mehr", async () => {
      await vereinbaren();
      await rechnungen.cancelInvoice(actor, invoiceId, "2026-11-20");
      expect(await inDerListe("2026-12-02")).toMatchObject({ listStatus: "storniert", dueDate: "2026-09-15", open: 0 });
      expect(await rechnungen.overdueInvoices("2026-12-02")).toEqual([]);
    });
  });

  describe("Vereinbaren", () => {
    it("lehnt ab, was nicht aufgeht, und speichert dann nichts", async () => {
      await expect(vereinbaren(RATEN.slice(0, 5))).rejects.toThrow(/Die Raten ergeben zusammen 2\.000,00.*offen sind 2\.400,00/);
      await expect(vereinbaren(RATEN, invoiceId, "2026-11-03")).rejects.toThrow("Vergangenheit");
      await zahlung(40_000, "2026-10-10");
      await expect(vereinbaren()).rejects.toThrow(/offen sind 2\.000,00/);
      expect(await sql`select id from installment_plans`).toHaveLength(0);
    });

    it("verschiebt Termine an Wochenenden und Feiertagen auf den nächsten Werktag, auch im Schreiben (§ 193 BGB)", async () => {
      // Allerheiligen in Bayern an einem Sonntag, Neujahr an einem Freitag
      const raten = [
        { dueDate: "2026-11-01", amount: 200_000 },
        { dueDate: "2027-01-01", amount: 40_000 },
      ];
      await vereinbaren(raten);
      const verschoben = [
        { dueDate: "2026-11-02", amount: 200_000 },
        { dueDate: "2027-01-04", amount: 40_000 },
      ];
      expect(await rechnungen.ratenzahlungenZu(invoiceId)).toMatchObject([{ installments: verschoben }]);
      expect(gesetzt.ratenzahlungen.at(-1)!.installments).toEqual(verschoben);
      expect((await inDerListe("2026-11-02")).listStatus).toBe("offen");
      expect((await inDerListe("2026-11-03")).listStatus).toBe("ueberfaellig");
    });

    it("kommt mit der Verbindung ihrer Transaktion aus, sonst blockieren sich viele gleichzeitige Anfragen", async () => {
      expect(await mitEinerVerbindung(() => vereinbaren())).toMatchObject({ id: expect.any(String) });
    }, 60_000);

    it("gibt es je Rechnung nur einmal", async () => {
      await vereinbaren();
      await expect(vereinbaren()).rejects.toThrow("schon eine Ratenzahlung");
    });

    it("geht nur zu einer festgeschriebenen Rechnung, an der etwas offen ist", async () => {
      const zu = async (id: string, grund: RegExp) => {
        expect((await rechnungen.ratenzahlungVorschlag(id, VEREINBART))!.problem).toMatch(grund);
        await expect(vereinbaren(RATEN, id)).rejects.toThrow(grund);
      };
      await zu((await entwurf()).id, /festgeschrieben/);
      const bezahlt = await rechnung();
      await zahlung(240_000, "2026-10-01", bezahlt.id);
      await zu(bezahlt.id, /nichts offen/);
      expect(await rechnungen.ratenzahlungVorschlag(crypto.randomUUID(), VEREINBART)).toBeNull();
    });
  });

  describe("Schreiben", () => {
    it("legt die Vereinbarung als PDF ab und behält sie nach dem Aufheben", async () => {
      const { id } = await vereinbaren();
      const vorher = (await rechnungen.loadRatenzahlungPdf(id))!;
      expect(Buffer.from(vorher.pdf).subarray(0, 5).toString()).toBe("%PDF-");
      expect(vorher.filename).toMatch(/^Ratenzahlung-.*Testfirma\.pdf$/);
      expect(gesetzt.ratenzahlungen).toMatchObject([{ date: VEREINBART, language: "de", buyer: { name: "Nordwerk Software GmbH" }, installments: RATEN }]);

      await rechnungen.ratenzahlungAufheben(actor, invoiceId, "2026-11-20");
      expect((await rechnungen.loadRatenzahlungPdf(id))!.pdf).toEqual(vorher.pdf);
      expect(await rechnungen.ratenzahlungenZu(invoiceId)).toMatchObject([{ id, agreedOn: VEREINBART, liftedOn: "2026-11-20" }]);
      expect(await rechnungen.loadRatenzahlungPdf(crypto.randomUUID())).toBeNull();
    });

    it("lässt sich in der Datenbank weder ändern noch löschen, nur fällig stellen und aufheben", async () => {
      await vereinbaren();
      await expect(sql`update installment_plans set agreed_on = '2026-01-01'`).rejects.toThrow("unveränderlich");
      await expect(sql`update installment_plans set installments = '[{}, {}]'::jsonb`).rejects.toThrow("unveränderlich");
      await expect(sql`delete from installment_plans`).rejects.toThrow("nicht löschen");
      await rechnungen.ratenzahlungAufheben(actor, invoiceId, "2026-11-20");
      await expect(sql`update installment_plans set lifted_on = null`).rejects.toThrow("unveränderlich");
    });
  });

  describe("Versand", () => {
    const zugangMit = async (templates: Record<string, { subject: string; body: string }>) =>
      (await import("../mail/mail.ts")).saveMailSettings(actor, {
        host: "smtp.example.com",
        port: 465,
        secure: true,
        username: "max",
        password: "geheim",
        fromAddress: "rechnung@testfirma.example",
        reminderTo: "max@testfirma.example",
        remindersEnabled: false,
        reminderDays: [],
        templates,
      });

    it("schlägt Empfänger und Text aus eigener Vorlage vor und hängt das gespeicherte Schreiben an", async () => {
      const { id } = await vereinbaren();
      const vorschlag = await rechnungen.ratenzahlungMailDraft(id, "Kim Muster");
      expect(vorschlag).toMatchObject({ to: "rechnung@nordwerk.example", configured: false });
      const { number } = await inDerListe(VEREINBART);
      expect(vorschlag.subject).toBe(`Ratenzahlung zur Rechnung ${number}`);
      expect(vorschlag.body).toContain("in 6 Raten über zusammen 2.400,00\u00a0€");
      expect(vorschlag.body).toContain("erste Rate ist am 02.11.2026 fällig");
      expect(vorschlag.attachments).toEqual([(await rechnungen.loadRatenzahlungPdf(id))!.filename]);
    });

    it("geht nicht mehr hinaus, wenn die Vereinbarung aufgehoben ist", async () => {
      const { id } = await vereinbaren();
      const mail = { to: "rechnung@nordwerk.example", subject: "Raten", body: "Anbei." };
      await expect(rechnungen.sendRatenzahlungMail(actor, id, mail)).rejects.toThrow("kein E-Mail-Zugang");
      await rechnungen.ratenzahlungAufheben(actor, invoiceId, VEREINBART);
      await expect(rechnungen.sendRatenzahlungMail(actor, id, mail)).rejects.toThrow("aufgehoben");
      await expect(rechnungen.ratenzahlungMailDraft(crypto.randomUUID())).rejects.toThrow("nicht gefunden");
    });

    it("geht nicht mehr hinaus, wenn an der Rechnung nichts mehr offen ist", async () => {
      const { id } = await vereinbaren();
      await zahlung(240_000, "2026-11-01");
      const mail = { to: "rechnung@nordwerk.example", subject: "Raten", body: "Anbei." };
      await expect(rechnungen.sendRatenzahlungMail(actor, id, mail)).rejects.toThrow("nichts mehr offen");
      await expect(rechnungen.ratenzahlungMailDraft(id)).rejects.toThrow("nichts mehr offen");
    });

    it("setzt in der eigenen Vorlage die Kundennummer aus der Rechnung ein (#4168)", async () => {
      await zugangMit({ "ratenzahlung:de": { subject: "Raten, Kunde {kundennummer}", body: "Anbei." } });
      const { id } = await vereinbaren();
      await sql`update contacts set kundennummer = '20002' where id = ${kunde}`;
      expect((await rechnungen.ratenzahlungMailDraft(id)).subject).toBe("Raten, Kunde 10001");
    });

    it("nennt in der Mail zur Mahnung die Fälligkeit der ersten fehlenden Rate", async () => {
      await zugangMit({ "mahnung:de": { subject: "Mahnung", body: "Fällig war der {faellig}." } });
      await vereinbaren();
      await zahlung(40_000, "2026-10-30");
      const { id } = await mahnung("2026-12-11");
      expect((await rechnungen.dunningMailDraft(id)).body).toBe("Fällig war der 01.12.2026.");
    });

    it("fordert im Zahlungslink von Mahnung und Mail nur die fehlende Rate (#1912)", async () => {
      await sql`update company set zahlungslink = 'https://paypal.me/muster/{betrag}'`;
      await zugangMit({ "mahnung:de": { subject: "Mahnung", body: "{zahlungslink}" } });
      await vereinbaren();
      const { id } = await mahnung("2026-11-10");
      expect((await rechnungen.dunningMailDraft(id)).body).toBe("https://paypal.me/muster/400.00");
      expect(gesetzt.mahnungen.at(-1)).toMatchObject({ paymentLink: { vorlage: "https://paypal.me/muster/{betrag}" }, amounts: { total: 40_000 } });
    });
  });

  it("steht mit jeder Änderung im Änderungsprotokoll", async () => {
    await vereinbaren();
    await rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-10");
    await rechnungen.ratenzahlungAufheben(actor, invoiceId, "2026-11-20");

    const protokoll = await sql`select actor, action, new_value ->> 'called_on' as faellig, new_value ->> 'lifted_on' as aufgehoben
      from audit_log where table_name = 'installment_plans' order by seq`;
    expect(protokoll.map((e) => [e.action, e.actor, e.faellig, e.aufgehoben])).toEqual([
      ["INSERT", actor, null, null],
      ["UPDATE", actor, "2026-11-10", null],
      ["UPDATE", actor, "2026-11-10", "2026-11-20"],
    ]);
  });

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
    { kontenrahmen: "SKR03", versteuerung: "soll" },
    { kontenrahmen: "SKR04", versteuerung: "ist" },
  ])(
    "ändert an Rechnung, Buchungen und Voranmeldung nichts ($kontenrahmen, $versteuerung)",
    async (firma) => {
      const stand = async () => ({
        rechnung: await sql`select * from invoices where id = ${invoiceId}`,
        buchungen: await sql`select e.date, e.source_type, l.account, l.debit, l.credit from journal_entries e join journal_lines l on l.entry_id = e.id
        order by e.date, e.source_type, l.account, l.debit, l.credit`,
        september: await vat.computeVatFigures({ year: 2026, month: 9 }),
        oktober: await vat.computeVatFigures({ year: 2026, month: 10 }),
        november: await vat.computeVatFigures({ year: 2026, month: 11 }),
      });
      /** Dieselben zwei Zahlungen, einmal mit und einmal ohne Vereinbarung */
      const ablauf = async (mitRaten: boolean) => {
        await aufbauen(firma);
        if (mitRaten) await vereinbaren();
        await zahlung(40_000, "2026-10-30");
        if (mitRaten) await rechnungen.restFaelligStellen(actor, invoiceId, "2026-11-02");
        await zahlung(200_000, "2026-11-28");
        const { rechnung: _, ...rest } = await stand();
        // Jeder Durchlauf legt eine eigene Rechnung an, nur ihre ID unterscheidet sich
        return JSON.parse(JSON.stringify(rest).replaceAll(invoiceId, "rechnung"));
      };

      await aufbauen(firma);
      const vorher = await stand();
      await vereinbaren();
      expect(await stand()).toEqual(vorher);

      const ohne = await ablauf(false);
      expect(ohne.buchungen.length).toBeGreaterThan(0);
      expect(await ablauf(true)).toEqual(ohne);
    },
    60_000,
  );
});
