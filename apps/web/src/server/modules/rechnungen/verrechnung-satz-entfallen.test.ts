import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Nimmt eine Korrektur einen von zwei Steuersätzen ganz zurück und ist sie verrechnet, trägt der Rest nur noch den anderen
 * Satz. Rechnung 1.000,00 € zu 19 % und 100,00 € zu 7 %, die 7-%-Position kommt zurück, offen bleiben 1.190,00 €.
 * Beide Positionen tragen die KOST1 eines Betriebs: Journal, Voranmeldung, Bericht je Betrieb und EÜR nennen dieselbe Steuer.
 */
describe.skipIf(!testDatabaseUrl)("Verrechnete Korrektur nimmt einen Steuersatz ganz zurück (Postgres)", () => {
  let invoices: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    bank = await import("../bank/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    auswertungen = await import("../auswertungen/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, invoice_settlements, invoices, invoice_number_counters, contacts,
      journal_entries, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, cost_centers, betriebe cascade`;
  }, 60_000);

  /** Rechnung, Korrektur der 7-%-Position und Verrechnung; liefert die Rechnung */
  async function aufbau(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll"): Promise<string> {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
        versteuerung, kontenrahmen, mehrere_betriebe)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567',
              '13/345/67890', 'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, true)`;
    const [betrieb] = await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by) values ('Beratung', 'gewerbe', true, 'test') returning id`;
    const [kost1] = await sql`insert into cost_centers (dimension, code, name, betrieb_id, created_by)
      values ('kost1', 'BER', 'Beratung', ${betrieb!.id}, 'test') returning id`;
    const kost1Id = kost1!.id as string;
    const { createContact } = await import("../stammdaten/index.ts");
    const contact = await createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Marktplatz 3",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "k@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await invoices.createDraft(actor, {
      contactId: contact.id,
      issueDate: "2026-01-10",
      serviceFrom: "2026-01-10",
      serviceTo: "2026-01-10",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [
        {
          description: "Beratung",
          quantity: 1000,
          unit: "Psch.",
          unitPrice: 100_000,
          taxRate: 1900,
          kost1Id,
        },
        {
          description: "Buch",
          quantity: 1000,
          unit: "Psch.",
          unitPrice: 10_000,
          taxRate: 700,
          kost1Id,
        },
      ],
    });
    const rechnung = (await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand)).id;
    const korrektur = await invoices.createCorrection(actor, rechnung, "2026-02-10");
    const { draftInputOf } = await import("./external-reference.ts");
    const geladen = (await invoices.getInvoice(korrektur.id))!;
    const eingabe = draftInputOf(geladen.invoice, geladen.lines);
    const buch = eingabe.lines.find((z) => z.taxRate === 700)!;
    await invoices.updateDraft(actor, korrektur.id, {
      ...eingabe,
      lines: [{ ...buch, unitPrice: -10_000 }],
    });
    const final = await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const { settleInvoices } = await import("./verrechnung.ts");
    await settleInvoices(actor, {
      invoiceId: rechnung,
      counterInvoiceId: final.id,
      amount: 10_700,
      date: "2026-02-11",
      note: "Verrechnung",
    });
    return rechnung;
  }

  async function zahlen(invoiceId: string, betrag: number, skonto: boolean): Promise<void> {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [import_] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'konto.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [umsatz] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${import_!.id}, '2026-03-05', ${betrag}, 'Musterkunde GmbH', 'h1') returning id`;
    const transactionId = umsatz!.id as string;
    if (skonto)
      await bank.allocateWithRest(actor, {
        transactionId,
        target: { kind: "invoice", invoiceId },
        rest: "skonto",
      });
    else
      await bank.allocate(actor, {
        kind: "invoice",
        transactionId,
        invoiceId,
        amount: betrag,
      });
  }

  /** Haben minus Soll der Umsatzsteuerkonten über alle Buchungen */
  async function salden(kontenrahmen: "SKR03" | "SKR04") {
    const { ust, ustNichtFaellig } = ACCOUNTS[kontenrahmen];
    const saldo = async (konto: string | number) => {
      const [zeile] = await sql`select coalesce(sum(credit - debit), 0)::int as s from journal_lines where account = ${konto}`;
      return zeile!.s as number;
    };
    return {
      ust19: await saldo(ust[1900]),
      ust7: await saldo(ust[700]),
      nichtFaellig19: await saldo(ustNichtFaellig[1900]),
      nichtFaellig7: await saldo(ustNichtFaellig[700]),
    };
  }

  /** Umsatzsteuer im März je Gruppe des Berichts je Betrieb: [19 %, 7 %] */
  async function jeBetrieb() {
    const bericht = (await auswertungen.betriebeUmsatzsteuer({ year: 2026, month: 3 }))!;
    return Object.fromEntries(bericht.gruppen.map((g) => [g.name, [g.kennzahlen.tax81, g.kennzahlen.tax86]]));
  }

  // euer: im März vereinnahmtes Entgelt und vereinnahmte Umsatzsteuer (§ 11 Abs. 1 EStG), bei Ist und Soll gleich
  const faelle = [
    { art: "ist", rest: "Zahlung", maerz: [100_000, 19_000], ust19: 19_000, euer: [100_000, 19_000] },
    { art: "ist", rest: "Skonto", maerz: [98_000, 18_620], ust19: 18_620, euer: [98_000, 18_620] },
    { art: "soll", rest: "Skonto", maerz: [-2_000, -380], ust19: 18_620, euer: [98_000, 18_620] },
    {
      art: "soll",
      rest: "Forderungsausfall",
      maerz: [-100_000, -19_000],
      ust19: 0,
      euer: [0, 0],
    },
  ] as const;

  for (const kontenrahmen of ["SKR03", "SKR04"] as const)
    for (const fall of faelle)
      it(`${kontenrahmen} ${fall.art}, Rest: ${fall.rest}`, { timeout: 60_000 }, async () => {
        const rechnung = await aufbau(kontenrahmen, fall.art);
        if (fall.rest === "Zahlung") await zahlen(rechnung, 119_000, false);
        if (fall.rest === "Skonto") await zahlen(rechnung, 116_620, true);
        if (fall.rest === "Forderungsausfall")
          await bank.writeOff(actor, {
            kind: "forderungsausfall",
            invoiceId: rechnung,
            date: "2026-03-05",
          });

        const va = await vat.computeVatFigures({ year: 2026, month: 3 });
        expect
          .soft(
            {
              kz81: va.kz81,
              tax81: va.tax81,
              kz86: va.kz86,
              tax86: va.tax86,
            },
            "Voranmeldung März",
          )
          .toEqual({
            kz81: fall.maerz[0],
            tax81: fall.maerz[1],
            kz86: 0,
            tax86: 0,
          });
        expect.soft(await salden(kontenrahmen), "Konten").toEqual({
          ust19: fall.ust19,
          ust7: 0,
          nichtFaellig19: 0,
          nichtFaellig7: 0,
        });
        expect.soft(await jeBetrieb(), "Bericht je Betrieb").toEqual({ Beratung: [fall.maerz[1], 0], "Ohne KOST1": [0, 0] });
        const { zeilen } = (await auswertungen.euerAusJournal(2026)).summe;
        expect.soft([zeilen.einnahmenSteuerpflichtig ?? 0, zeilen.vereinnahmteUst ?? 0], "EÜR").toEqual(fall.euer);
      });
});
