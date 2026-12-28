import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

type Gesendet = { to: string; subject: string; text: string; attachments?: { filename: string }[] };

/** Rechnungen vom 1.9.2026 mit 14 Tagen Ziel: fällig am 15.9. */
const HEUTE = "2026-10-15";
const IBAN = "DE89370400440532013000";

/*
 * Vorbereitete Zahlungserinnerungen (#4064): Haben bereitet nur vor und sendet erst nach der Freigabe. Jede Bremse gilt beim
 * Vorbereiten und beim Freigeben noch einmal, je Rechnung entsteht höchstens eine Erinnerung.
 */
describe.skipIf(!testDatabaseUrl)("Vorbereitete Zahlungserinnerungen (Postgres, #4064)", () => {
  let erinnerung: typeof import("./zahlungserinnerung.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let mail: typeof import("../mail/mail.ts");
  let sql: postgres.Sql;
  let kunde: string;
  let konto: string;
  const actor = "test-user";
  const gesendet: Gesendet[] = [];
  let postfachVoll = false;

  beforeAll(async () => {
    sql = await setupTestDb();
    erinnerung = await import("./zahlungserinnerung.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
    mail = await import("../mail/mail.ts");
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: Gesendet) => {
          if (postfachVoll) throw new Error("Postfach voll");
          gesendet.push(message);
          return transport.sendMail(message);
        },
      };
    });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const kontakt = (name: string, felder: Record<string, unknown> = {}) =>
    contacts.createContact(actor, {
      kundennummer: "",
      name,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
      paymentReminders: true,
      ...felder,
    } as never);

  /** Festgeschrieben und, wenn nicht anders verlangt, aus Haben per E-Mail an den Kunden gesendet */
  async function rechnung(
    net = 100_000,
    { gesendetAn = "buchhaltung@nordwerk.example", ...felder }: Record<string, unknown> & { gesendetAn?: string | null } = {},
  ) {
    const entwurf = await invoices.createDraft(actor, {
      contactId: kunde,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: net, taxRate: 1900 }],
      ...felder,
    } as never);
    const fertig = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    if (gesendetAn !== null) {
      await invoices.sendInvoiceMail(actor, fertig.id, { to: gesendetAn, subject: "Rechnung", body: "Anbei die Rechnung." });
      gesendet.length = 0;
    }
    return fertig;
  }

  /** Abruf oder Datei bis zu diesem Tag, ohne Umsätze */
  const abgerufenBis = (tag: string, { created_at = new Date().toISOString(), warnings = [] as string[] } = {}) =>
    sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped, warnings, created_at)
      values (${konto}, 'Abruf', ${crypto.randomUUID()}, 'camt053', '2026-09-01', ${tag}, 0, 1, ${JSON.stringify(warnings)}::text::jsonb, ${created_at}) returning id`;

  async function eingang(amount: number, felder: { purpose?: string; name?: string; tag?: string } = {}) {
    const [imported] = await sql`select id from bank_imports limit 1`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, currency, counterparty_name, purpose, dedup_hash)
      values (${konto}, ${imported!.id}, ${felder.tag ?? "2026-10-14"}, ${amount}, 'EUR', ${felder.name ?? "Unbekannt"}, ${felder.purpose ?? "Zahlung"}, ${crypto.randomUUID()})`;
  }

  const bezahlen = (invoiceId: string, amount = 119_000) =>
    bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate: HEUTE,
      amount,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Zahlung",
      ziel: { kind: "invoice", invoiceId },
    });

  const liste = (heute = HEUTE) => erinnerung.zahlungserinnerungen(heute, bank.mahnBankstand);
  const vonHandGemahnt = (invoiceId: string) =>
    invoices.createDunning(
      actor,
      { invoiceId, level: 1, dueDate: "2026-10-25", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" } as never,
      HEUTE,
    );

  /** Freigabe, bei der `ereignis` zwischen der Prüfung des Bankabgleichs und dem Erstellen der Mahnung geschieht */
  const gibFreiWaehrend = (auswahl: { id: string; open: number; empfaenger: string }[], ereignis: () => Promise<unknown>) =>
    erinnerung.gibErinnerungenFrei(actor, auswahl, HEUTE, {
      ...bank.mahnBankstand,
      wartendeEingaenge: async (rechnungen) => {
        const treffer = await bank.mahnBankstand.wartendeEingaenge(rechnungen);
        await ereignis();
        return treffer;
      },
    });
  const freigeben = async (auswahl?: { id: string; open: number; empfaenger: string }[], heute = HEUTE) =>
    erinnerung.gibErinnerungenFrei(actor, auswahl ?? (await liste(heute)).bereit, heute, bank.mahnBankstand);
  const mahnungen = async () =>
    (await sql`select invoice_id, level, fee, flat_fee, interest, open, total, due_date::text, prepared from dunnings order by created_at`).map((r) => ({
      ...r,
    }));

  beforeEach(async () => {
    gesendet.length = 0;
    postfachVoll = false;
    await leeren(sql)`truncate mail_log, mail_settings, dunning_holds, dunnings, write_offs, allocations, bank_manual_entries, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters, contact_versions, contacts, company,
      letterhead_profiles cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, dunning)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', ${IBAN}, 'COBADEFFXXX', 'Commerzbank',
              '{"baseRate": 127, "fees": {"1": 250, "2": 500, "3": 1000}, "deadlineDays": 10}'::jsonb)`;
    kunde = (await kontakt("Nordwerk Software GmbH", { kundennummer: "10001" })).id;
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: IBAN })).id;
    await abgerufenBis("2026-10-14");
    await mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "rechnung@testfirma.example",
      reminderTo: "max@testfirma.example",
      remindersEnabled: false,
      reminderDays: [],
    });
  }, 30_000);

  it("bereitet nur für eingeschaltete Kunden vor und sendet dabei nichts", async () => {
    const offen = await rechnung();
    kunde = (await kontakt("Südwerk GmbH", { kundennummer: "10002", paymentReminders: false })).id;
    await rechnung();

    const { bereit, angehalten, nichtGesendet } = await liste();
    expect(bereit).toEqual([
      expect.objectContaining({
        id: offen.id,
        number: offen.number,
        customer: "Nordwerk Software GmbH",
        open: 119_000,
        empfaenger: "buchhaltung@nordwerk.example",
      }),
    ]);
    expect([angehalten, nichtGesendet]).toEqual([[], []]);
    expect(await mahnungen()).toEqual([]);
    expect(gesendet).toEqual([]);
  });

  it("wartet die eingestellten Tage nach der Fälligkeit ab, ohne Einstellung sieben", async () => {
    await rechnung();
    expect((await liste("2026-09-21")).bereit).toHaveLength(0);
    await abgerufenBis("2026-09-22");
    expect((await liste("2026-09-22")).bereit).toHaveLength(1);

    await sql`update company set dunning = dunning || '{"reminderAfterDays": 30}'::jsonb`;
    expect((await liste("2026-10-14")).bereit).toHaveLength(0);
    expect((await liste("2026-10-15")).bereit).toHaveLength(1);
  });

  it("die Freigabe erstellt die erste Stufe ohne Gebühr und Zinsen und sendet sie an die Adresse der Rechnung", async () => {
    const invoice = await rechnung(100_000, { gesendetAn: "rechnungen@nordwerk.example" });

    expect(await freigeben()).toEqual([{ id: invoice.id, nummer: invoice.number, fehler: null, versand: { status: "gesendet" } }]);

    expect(await mahnungen()).toEqual([
      {
        invoice_id: invoice.id,
        level: 1,
        fee: 0,
        flat_fee: 0,
        interest: 0,
        open: 119_000,
        total: 119_000,
        due_date: "2026-10-25",
        prepared: true,
      },
    ]);
    expect(gesendet).toHaveLength(1);
    expect(gesendet[0]!.to).toBe("rechnungen@nordwerk.example");
    expect(gesendet[0]!.attachments!.map((a) => a.filename)).toEqual([expect.stringMatching(/^Zahlungserinnerung-/)]);
    const [protokoll] = await invoices.mailsForInvoice(invoice.id);
    expect(protokoll).toMatchObject({ kind: "mahnung", ok: true, recipient: "rechnungen@nordwerk.example", vorbereitet: true });
    expect((await invoices.dunningsFor([invoice.id]))[0]).toMatchObject({ level: 1, prepared: true });
  });

  it("geht je Rechnung höchstens einmal hinaus, auch bei zwei gleichzeitigen Klicks", async () => {
    await rechnung();
    const auswahl = (await liste()).bereit;

    await Promise.all([freigeben(auswahl), freigeben(auswahl)]);
    await freigeben(auswahl);

    expect(await mahnungen()).toHaveLength(1);
    expect(gesendet).toHaveLength(1);
    expect(await liste()).toEqual({ bereit: [], angehalten: [], nichtGesendet: [] });
    // Auch nach der Frist folgt nichts von selbst: Die nächste Stufe bleibt Handarbeit
    await abgerufenBis("2026-11-30");
    expect(await liste("2026-11-30")).toEqual({ bereit: [], angehalten: [], nichtGesendet: [] });
  });

  it("bereitet nichts vor, wenn schon von Hand gemahnt ist, und sendet eine Mahnung von Hand nicht mit", async () => {
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    await vonHandGemahnt(invoice.id);

    expect(await liste()).toEqual({ bereit: [], angehalten: [], nichtGesendet: [] });
    expect(await freigeben(auswahl)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/steht nicht mehr/), versand: null })]);
    expect(await mahnungen()).toHaveLength(1);
    expect(gesendet).toEqual([]);
  });

  /** Beide Zeitpunkte: vor dem Vorbereiten und zwischen Vorbereiten und Freigeben */
  async function haeltAn(bremse: () => Promise<unknown>, grund: RegExp, heute = HEUTE) {
    await rechnung();
    const auswahl = (await liste()).bereit;
    expect(auswahl).toHaveLength(1);
    await bremse();

    const danach = await liste(heute);
    expect(danach.bereit).toEqual([]);
    expect(danach.angehalten).toEqual([expect.objectContaining({ id: auswahl[0]!.id, grund: expect.stringMatching(grund) })]);
    expect(await freigeben(auswahl, heute)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(grund), versand: null })]);
    expect(await mahnungen()).toEqual([]);
    expect(gesendet).toEqual([]);
  }

  it("hält an, wenn im Bankabgleich eine Zahlung über den offenen Betrag wartet", () => haeltAn(() => eingang(119_000), /Zahlungseingang/));

  it("hält auch bei einem Eingang an, der nur mit Skonto zur Rechnung passt", async () => {
    await rechnung(100_000, { skonto: [{ days: 14, percent: 200 }], paymentTermDays: 14 });
    await eingang(116_620, { name: "Unbekannt", purpose: "Danke", tag: "2026-09-10" });
    expect((await liste()).angehalten).toEqual([expect.objectContaining({ grund: expect.stringMatching(/Zahlungseingang/) })]);
  });

  it("hält an, wenn das Konto auf der Rechnung länger nicht abgerufen ist", async () => {
    await haeltAn(async () => {}, /nur bis 14\.10\.2026/, "2026-10-18");
    await abgerufenBis("2026-10-18");
    expect((await liste("2026-10-18")).bereit).toHaveLength(1);
  });

  it("hält bei jedem offenen Eingang des Kunden an, auch wenn Betrag und Rechnungsnummer nicht passen", () =>
    haeltAn(() => eingang(178_00, { name: "NORDWERK SOFTWARE", purpose: "Wartung September und Oktober" }), /Zahlungseingang/));

  it("hält auch bei einem vorgemerkten Eingang an, den die Bank noch nicht gebucht hat", () =>
    haeltAn(
      () => sql`insert into bank_pending_transactions (bank_account_id, amount, pending_counterparty_name) values (${konto}, 119000, 'Nordwerk Software')`,
      /vorgemerkten/,
    ));

  const pending = (amount: number, name: string, purpose = "") =>
    sql`insert into bank_pending_transactions (bank_account_id, amount, pending_counterparty_name, pending_purpose) values (${konto}, ${amount}, ${name}, ${purpose})`;

  it("hält bei einem Eingang des Kunden an, dessen Namen die Bank ohne Umlaute schreibt", async () => {
    kunde = (await kontakt("Grünwerk Möbel GmbH", { kundennummer: "10003" })).id;
    await rechnung();
    await eingang(178_00, { name: "GRUENWERK MOEBEL GMBH", purpose: "Wartung September und Oktober" });
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält bei einem Eingang des Kunden an, dessen Name nur aus kurzen Wörtern besteht", async () => {
    kunde = (await kontakt("XY AG", { kundennummer: "10003" })).id;
    await rechnung();
    await eingang(178_00, { name: "XY AG", purpose: "Wartung September und Oktober" });
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält bei einem Eingang unter dem heutigen Namen des Kontakts an", async () => {
    await rechnung();
    await sql`update contacts set name = 'Rheinpixel Medien GmbH' where id = ${kunde}`;
    await eingang(178_00, { name: "RHEINPIXEL MEDIEN", purpose: "Wartung September und Oktober" });
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält an, wenn Haben die Umsätze erst ab einem Tag nach der Rechnung kennt", async () => {
    await rechnung();
    await leeren(sql)`truncate bank_imports cascade`;
    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
      values (${konto}, 'Oktober.csv', ${crypto.randomUUID()}, 'camt053', '2026-10-10', '2026-10-14', 0, 1)`;
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält an, wenn seit der Rechnung ein Auszug fehlt", async () => {
    await rechnung();
    await leeren(sql)`truncate bank_imports cascade`;
    for (const [von, bis] of [
      ["2026-08-01", "2026-08-31"],
      ["2026-10-01", "2026-10-14"],
    ] as const)
      await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
        values (${konto}, ${von}, ${crypto.randomUUID()}, 'camt053', ${von}, ${bis}, 0, 1)`;
    expect((await liste()).bereit).toEqual([]);
  });

  const datei = (filename: string, zeilen: string[]) =>
    bank.importStatement(actor, { filename, bytes: new TextEncoder().encode(zeilen.join("\n")) }, konto).then(() => undefined);
  const N26_KOPF = '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)"';
  const n26 = (tage: string[]) =>
    datei(`n26-${tage[0]}.csv`, [N26_KOPF, ...tage.map((tag) => `"${tag}","${tag}","Hosting AG","",Presentment,"Rechnung ${tag}","Main Account",-11.90`)]);

  it("geht durch, wenn Monatsdateien ohne Zeitraum und Saldo aneinander anschließen, auch über umsatzfreie Tage", async () => {
    await rechnung();
    await leeren(sql)`truncate bank_imports cascade`;
    // Der 29. und 30.8. sind ein Wochenende, die Dateien sind vollständig
    await n26(["2026-08-03", "2026-08-28"]);
    await n26(["2026-09-02", "2026-09-29"]);
    await n26(["2026-10-01", "2026-10-14"]);
    expect(await liste()).toMatchObject({ bereit: [expect.objectContaining({ open: 119_000 })], angehalten: [] });
  });

  it("hält an, wenn ein leerer Auszug mit einem anderen Saldo beginnt, als der vorige endet", async () => {
    await rechnung();
    await leeren(sql)`truncate bank_imports cascade`;
    const kopf = (tag: string, saldo: string) => [
      `"Girokonto";"${IBAN}"`,
      '""',
      `"Kontostand vom ${tag}:";"${saldo} €"`,
      '""',
      '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"',
    ];
    await datei("august.csv", [
      ...kopf("31.08.2026", "1.000,00"),
      '"03.08.26";"03.08.26";"Gebucht";"Testfirma";"Hosting AG";"Rechnung 1";"Ausgang";"";"-11,90";"";"";""',
    ]);
    // 1.190,00 € mehr als am 31.8.: Der Eingang steht im Auszug für September, und der fehlt
    await datei("oktober.csv", kopf("14.10.2026", "2.190,00"));
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält bei einem vorgemerkten Eingang über den offenen Betrag auch unter fremdem Namen an", async () => {
    await rechnung();
    await pending(119_000, "Unbekannt");
    expect((await liste()).bereit).toEqual([]);
  });

  it("hält bei einem vorgemerkten Teilbetrag mit der Rechnungsnummer auch unter fremdem Namen an", async () => {
    const r = await rechnung();
    await pending(50_000, "Unbekannt", `Rechnung ${r.number}`);
    expect((await liste()).bereit).toEqual([]);
  });

  it("erstellt nichts, wenn zwischen Prüfen und Erstellen eine Teilzahlung zugeordnet wird", async () => {
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    const [ergebnis] = await gibFreiWaehrend(auswahl, () => bezahlen(invoice.id, 50_000));
    expect(ergebnis!.versand).toBeNull();
    expect(await mahnungen()).toEqual([]);
    expect(gesendet).toEqual([]);
  });

  it("hält an, wenn das Konto auf der Rechnung ausgeschlossen ist", async () => {
    await rechnung();
    await sql`update bank_accounts set excluded_at = now() where id = ${konto}`;
    expect((await liste()).bereit).toEqual([]);
  });

  it("sendet eine Mahnung nicht, die zwischen Prüfen und Erstellen von Hand entstanden ist", async () => {
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    const [ergebnis] = await gibFreiWaehrend(auswahl, () => vonHandGemahnt(invoice.id));
    expect(ergebnis!.versand).toBeNull();
    expect(gesendet).toEqual([]);
  });

  it("bereitet nichts vor, wenn schon die bisherige Buchhaltung gemahnt hat", async () => {
    const invoice = await rechnung();
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const imp = crypto.randomUUID();
      const [v] =
        await tx`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, date, status, net, tax, gross, taxes, categories, raw)
        values ('invoice/1', 'sevdesk', ${imp}, 'invoice', 'einnahme', '2026-09-01', 'open', 100000, 19000, 119000, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb) returning id`;
      await tx`insert into legacy_dunnings (external_id, source, import_id, invoice_external_id, level, number, date, status, contact_name, currency, raw)
        values ('mahnung/1', 'sevdesk', ${imp}, 'invoice/1', 1, 'MA-1', '2026-10-01', 'sent', 'Nordwerk', 'EUR', '{}'::jsonb)`;
      await tx`update invoices set lexoffice_voucher_id = ${v!.id} where id = ${invoice.id}`;
    });
    const l = await liste();
    await leeren(sql)`truncate legacy_dunnings, lexoffice_vouchers cascade`;
    expect(l).toEqual({ bereit: [], angehalten: [], nichtGesendet: [] });
  });

  it("zeigt eine Erinnerung ohne Protokoll des Versands als unterbrochen", async () => {
    const invoice = await rechnung();
    await freigeben();
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from mail_log where dunning_id is not null`;
    });
    expect(await liste()).toEqual({
      bereit: [],
      angehalten: [],
      nichtGesendet: [expect.objectContaining({ id: invoice.id, grund: expect.stringMatching(/unterbrochen/) })],
    });
  });

  it("ein Eingang eines anderen Kunden über einen anderen Betrag hält nicht an", async () => {
    await rechnung();
    await eingang(178_00, { name: "Rheinpixel GmbH", purpose: "Wartung" });
    expect((await liste()).bereit).toHaveLength(1);
  });

  it("ein vorgemerkter Umsatz mit Datum nach dem Import macht das Konto nicht aktuell", () =>
    haeltAn(() => abgerufenBis("2026-10-30", { created_at: "2026-10-14T10:00:00+02:00" }), /nur bis 14\.10\.2026/, "2026-10-18"));

  it("ein gefilterter Export macht das Konto nicht aktuell", () =>
    haeltAn(
      () => abgerufenBis("2026-10-18", { warnings: ["Gefilterter Export (Suche „RE“): Haben übernimmt nur diese Umsätze."] }),
      /nur bis 14\.10\.2026/,
      "2026-10-18",
    ));

  it("bei einem Abruf in Teilen zählt, bis wohin er vollständig ist", async () => {
    const [quelle] = await sql`insert into import_sources (bank_account_id, provider, external_account_id, account_kind)
      values (${konto}, 'enable_banking', 'k1', 'bank') returning id`;
    const lieferung = async (teil: number, vollstaendigBis: string | null) => {
      const [abruf] = await abgerufenBis("2026-10-18");
      await sql`insert into import_batches (source_id, idempotency_key, fetch_id, part_index, part_last, coverage_from, coverage_to, blocking, fingerprint,
          bank_import_id, checkpoint, complete)
        values (${quelle!.id}, ${`teil-${teil}`}, 'abruf', ${teil}, ${vollstaendigBis !== null}, '2026-09-01', '2026-10-18', 0, 'x', ${abruf!.id},
          ${vollstaendigBis}, ${vollstaendigBis !== null})`;
    };
    await haeltAn(() => lieferung(0, null), /nur bis 14\.10\.2026/, "2026-10-18");
    await lieferung(1, "2026-10-16");
    expect((await liste("2026-10-18")).bereit).toHaveLength(1);
  });

  it("ein von Hand eingetragener Umsatz macht das Konto nicht aktuell", () =>
    haeltAn(
      () => sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
        values (${konto}, 'Von Hand', ${crypto.randomUUID()}, 'hand', '2026-10-18', '2026-10-18', 1, 0)`,
      /nur bis 14\.10\.2026/,
      "2026-10-18",
    ));

  it("hält an, wenn Haben das Konto auf der Rechnung nicht kennt", async () => {
    await sql`update company set iban = 'DE02120300000000202051'`;
    await rechnung();
    expect((await liste()).angehalten).toEqual([expect.objectContaining({ grund: expect.stringMatching(/nicht im Bankabgleich/) })]);
  });

  it("hält an, wenn die Rechnung vom Mahnen ausgenommen ist", () =>
    haeltAn(async () => {
      const [row] = await sql`select id from invoices`;
      await invoices.setDunningHold(actor, { invoiceId: row!.id, until: "2026-10-31", reason: "Reklamation" }, HEUTE);
    }, /31\.10\.2026/));

  it("nennt Rechnungen, die Haben nie erfolgreich per E-Mail geschickt hat, als angehalten", async () => {
    await rechnung(100_000, { gesendetAn: null });
    postfachVoll = true;
    await rechnung(20_000);

    const { bereit, angehalten } = await liste();
    expect(bereit).toEqual([]);
    expect(angehalten.map((e) => e.grund)).toEqual([expect.stringMatching(/nicht per E-Mail/), expect.stringMatching(/nicht per E-Mail/)]);
  });

  it("geht nicht hinaus, wenn sich Betrag oder Empfänger seit der Anzeige geändert haben", async () => {
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate: "2026-10-15",
      amount: 50_000,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Teilzahlung",
      ziel: { kind: "invoice", invoiceId: invoice.id },
    } as never);
    expect(await freigeben(auswahl)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/geändert/), versand: null })]);
    expect((await liste()).bereit).toEqual([expect.objectContaining({ open: 69_000 })]);

    const neu = (await liste()).bereit;
    await invoices.sendInvoiceMail(actor, invoice.id, { to: "neu@nordwerk.example", subject: "Rechnung", body: "Noch einmal." });
    gesendet.length = 0;
    expect(await freigeben(neu)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/geändert/), versand: null })]);
    expect(await mahnungen()).toEqual([]);
    expect(gesendet).toEqual([]);
  });

  it("nach dem Ausschalten am Kunden geht eine schon angezeigte Erinnerung nicht mehr hinaus", async () => {
    await rechnung();
    const auswahl = (await liste()).bereit;
    await sql`update contacts set payment_reminders = false`;
    expect(await freigeben(auswahl)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/steht nicht mehr/), versand: null })]);
    expect(await mahnungen()).toEqual([]);
  });

  it.each([
    ["die Rechnung bezahlt ist", (invoiceId: string) => bezahlen(invoiceId)],
    ["ein Eingang des Kunden im Bankabgleich wartet", () => eingang(50_000, { name: "Nordwerk Software" })],
    ["der Schalter am Kunden aus ist", () => sql`update contacts set payment_reminders = false`],
  ])("wartet die Freigabe auf den Versand anderer, geht nichts hinaus, wenn inzwischen %s", async (_, ereignis) => {
    const { mitVersandsperre } = await import("../elster/index.ts");
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    // Haben versendet höchstens drei zugleich: Die Freigabe erstellt die Mahnung und steht dann an
    const loslassen: (() => void)[] = [];
    const andere = [1, 2, 3].map((n) => mitVersandsperre(`haben.rechnung-versand.anderer-${n}`, () => new Promise<void>((frei) => loslassen.push(frei))));
    await vi.waitFor(() => expect(loslassen).toHaveLength(3), 10_000);
    const klick = freigeben(auswahl);
    await vi.waitFor(async () => expect(await mahnungen()).toHaveLength(1), 10_000);
    await ereignis(invoice.id);
    for (const frei of loslassen) frei();
    const [[ergebnis]] = await Promise.all([klick, ...andere]);
    expect(ergebnis).toMatchObject({ versand: { status: "fehlgeschlagen" } });
    expect(gesendet).toEqual([]);
  });

  it("nennt eine Erinnerung nicht unterbrochen, die Haben selbst vor dem Senden angehalten hat", async () => {
    const { mitVersandsperre } = await import("../elster/index.ts");
    const invoice = await rechnung();
    const auswahl = (await liste()).bereit;
    const loslassen: (() => void)[] = [];
    const andere = [1, 2, 3].map((n) => mitVersandsperre(`haben.rechnung-versand.anderer-${n}`, () => new Promise<void>((frei) => loslassen.push(frei))));
    await vi.waitFor(() => expect(loslassen).toHaveLength(3), 10_000);
    const klick = freigeben(auswahl);
    await vi.waitFor(async () => expect(await mahnungen()).toHaveLength(1), 10_000);
    await eingang(50_000, { name: "Nordwerk Software" });
    for (const frei of loslassen) frei();
    await Promise.all([klick, ...andere]);
    expect(gesendet).toEqual([]);

    // Der Eingang gehörte zu etwas anderem und ist erledigt
    await leeren(sql)`truncate bank_transactions cascade`;
    expect((await liste()).nichtGesendet).toEqual([
      expect.objectContaining({ id: invoice.id, unterbrochen: false, grund: expect.not.stringMatching(/unterbrochen/) }),
    ]);
  });

  it("scheitert der Versand, steht der Grund an der Rechnung, und erneut geht dieselbe Erinnerung hinaus", async () => {
    const invoice = await rechnung();
    postfachVoll = true;
    expect(await freigeben()).toEqual([
      expect.objectContaining({ fehler: null, versand: { status: "fehlgeschlagen", fehler: expect.stringMatching(/Postfach voll/) } }),
    ]);
    expect((await invoices.mailsForInvoice(invoice.id))[0]).toMatchObject({
      kind: "mahnung",
      ok: false,
      error: expect.stringMatching(/Postfach voll/),
      vorbereitet: true,
    });

    const { bereit, nichtGesendet } = await liste();
    expect(bereit).toEqual([]);
    expect(nichtGesendet).toEqual([expect.objectContaining({ id: invoice.id, grund: expect.stringMatching(/Postfach voll/), unterbrochen: false })]);

    // Auch hier gelten die Bremsen noch einmal
    await invoices.setDunningHold(actor, { invoiceId: invoice.id, until: "2026-10-31", reason: "Reklamation" }, HEUTE);
    expect(await freigeben(nichtGesendet)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/31\.10\.2026/), versand: null })]);
    await invoices.liftDunningHold(actor, invoice.id);

    postfachVoll = false;
    expect(await freigeben(nichtGesendet)).toEqual([expect.objectContaining({ fehler: null, versand: { status: "gesendet" } })]);
    expect(await mahnungen()).toHaveLength(1);
    expect(gesendet).toHaveLength(1);
    expect((await liste()).nichtGesendet).toEqual([]);
  });

  it("sendet eine gescheiterte Erinnerung nicht mehr, wenn sich der offene Betrag geändert hat", async () => {
    const invoice = await rechnung();
    postfachVoll = true;
    await freigeben();
    postfachVoll = false;
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate: "2026-10-15",
      amount: 50_000,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Teilzahlung",
      ziel: { kind: "invoice", invoiceId: invoice.id },
    } as never);
    const { nichtGesendet, angehalten } = await liste();
    expect(nichtGesendet).toEqual([]);
    expect(angehalten).toEqual([expect.objectContaining({ id: invoice.id, grund: expect.stringMatching(/offene Betrag/) })]);
    expect(await freigeben(angehalten)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/offene Betrag/), versand: null })]);
  });

  it("bleibt sichtbar, wenn sie nie hinausging und ihre Frist um ist, und geht dann nicht mehr hinaus", async () => {
    const invoice = await rechnung();
    postfachVoll = true;
    await freigeben();
    postfachVoll = false;
    // Zehn Tage Frist ab dem 15.10.: Am letzten Tag wäre sie schon beim Eintreffen um
    const letzterTag = "2026-10-25";
    await abgerufenBis(letzterTag);
    const { nichtGesendet, angehalten } = await liste(letzterTag);
    expect(nichtGesendet).toEqual([]);
    expect(angehalten).toEqual([expect.objectContaining({ id: invoice.id, grund: expect.stringMatching(/nie hinaus.*Frist/) })]);
    expect(await freigeben(angehalten, letzterTag)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/Frist/), versand: null })]);
    expect(gesendet).toEqual([]);
  });

  it("hält bereits Bezahltes, Fremdwährung und Abgetretenes an", async () => {
    await rechnung(10_000, { paymentMethod: "bereits_bezahlt", paidVia: "PayPal", paidOn: "2026-09-01" });
    const usa = await kontakt("Harbour Design Inc.", { land: "US", plz: "10001", ort: "New York" });
    await rechnung(20_000, {
      contactId: usa.id,
      taxTreatment: "drittland",
      currency: "USD",
      exchangeRate: "1,16",
      exchangeRateDate: "2026-09-01",
      lines: [{ description: "Review", quantity: 1000, unit: "Psch.", unitPrice: 20_000, taxRate: 0 }],
    });
    await rechnung(30_000, {
      factoring: { name: "Muster Factoring GmbH", iban: "DE02120300000000202051", accountHolder: "Muster Factoring GmbH", notice: "Abgetreten." },
    });
    expect((await liste()).angehalten.map((e) => e.grund).sort()).toEqual([
      "Die Forderung ist abgetreten.",
      "Die Rechnung ist als bereits bezahlt ausgestellt.",
      expect.stringMatching(/lautet auf USD/),
    ]);
    expect((await liste()).bereit).toEqual([]);
  });

  it("ohne E-Mail-Zugang entsteht keine Mahnung", async () => {
    await rechnung();
    const auswahl = (await liste()).bereit;
    await leeren(sql)`truncate mail_settings cascade`;
    expect(await freigeben(auswahl)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/E-Mail-Zugang/), versand: null })]);
    expect(await mahnungen()).toEqual([]);
  });

  it("gebucht wird nichts, und die Rechnung bleibt unverändert", async () => {
    await rechnung();
    const stand = async () => [await sql`select * from journal_entries order by id`, await sql`select * from invoices order by id`];
    const vorher = await stand();
    await freigeben();
    expect(await stand()).toEqual(vorher);
  });

  it("bereitet eine Erinnerung für eine überfällige Rate auch vor der Fälligkeit der Rechnung vor (#4065)", async () => {
    // Rechnung vom 1.9. mit 60 Tagen Ziel (fällig 31.10.), erste Rate schon am 1.10. fällig; HEUTE ist der 15.10.
    const invoice = await rechnung(100_000, { paymentTermDays: 60 });
    await invoices.ratenzahlungVereinbaren(
      actor,
      {
        invoiceId: invoice.id,
        installments: [
          { dueDate: "2026-10-01", amount: 59_500 },
          { dueDate: "2026-11-15", amount: 59_500 },
        ],
      },
      "2026-09-02",
    );

    const { bereit, angehalten, nichtGesendet } = await liste();
    expect(bereit).toEqual([expect.objectContaining({ id: invoice.id, dueDate: "2026-10-01", open: 59_500 })]);
    expect([angehalten, nichtGesendet]).toEqual([[], []]);

    // Versand scheitert einmal: Mahnung entsteht über den fälligen Ratenbetrag mit Ratenbezug im Text
    postfachVoll = true;
    await freigeben(bereit);
    postfachVoll = false;
    const [mahnung] = await invoices.dunningsFor([invoice.id]);
    expect(mahnung).toMatchObject({ level: 1, prepared: true, open: 59_500, total: 59_500 });
    expect(mahnung!.intro).toMatch(/vereinbarten Ratenzahlung.*Rate/);

    // Teilzahlung senkt den offenen Ratenbetrag: die vorbereitete Erinnerung ist überholt
    await bezahlen(invoice.id, 10_000);
    const danach = await liste();
    expect(danach.nichtGesendet).toEqual([]);
    expect(danach.angehalten).toEqual([expect.objectContaining({ id: invoice.id, open: 49_500, grund: expect.stringMatching(/offene Betrag/) })]);
    expect(await freigeben(danach.angehalten)).toEqual([expect.objectContaining({ fehler: expect.stringMatching(/offene Betrag/), versand: null })]);
    expect(gesendet).toEqual([]);
  });
});
