import type postgres from "postgres";
import * as core from "@haben/core";
import type { StripeClient } from "@haben/import";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Was in einem Zeitraum offen ist und wie weit die Umsätze der Konten reichen (#1635). Die Vorprüfung der Voranmeldung zählt
 * damit (vat-figures.test.ts), die BWA ebenso (bwa.test.ts, bwa-form01.test.ts). Alle Daten sind erfunden.
 */

function dkbCsv(iban: string, rows: [date: string, purpose: string, amount: string][], zeitraum?: string) {
  const header = `"Girokonto";"${iban}"\n${zeitraum ? `"Zeitraum:";"${zeitraum}"\n` : ""}""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map(([date, purpose, amount]) =>
      [date, date, "Gebucht", "Nordlicht", "Kunde", purpose, amount.startsWith("-") ? "Ausgang" : "Eingang", "", amount, "", "", ""]
        .map((c) => `"${c}"`)
        .join(";"),
    )
    .join("\n");
  return { bytes: new TextEncoder().encode(`${header}${columns}${body}\n`), filename: `${crypto.randomUUID()}.csv` };
}

const GIRO = "DE12 1203 0000 1234 5678 90";

describe.skipIf(!testDatabaseUrl)("Vollständigkeit: offene Vorgänge und Abdeckung der Konten (Postgres, #1635)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let offen: typeof import("./index.ts");
  const actor = "test-user";
  let docSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    documents = await import("../belege/documents.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    offen = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate psp_connections, etsy_connections, store_connections, allocations, bank_transactions, bank_imports,
      bank_accounts, document_amounts, documents, recurring_documents, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
  });

  async function beleg(documentDate: string | null) {
    docSeq++;
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, 7]), filename: `b${docSeq}.jpg` });
    if (documentDate)
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          supplierName: "Rechenzentrum Süd",
          supplierUstId: "",
          invoiceNumber: `R${docSeq}`,
          documentDate,
          dueDate: null,
          category: "software",
          payment: "bank",
          note: "",
          amounts: [{ taxRate: 1900, net: 1_000, tax: 190 }],
          privateShare: 0,
          reverseCharge: null,
        }),
      );
  }

  async function entwurf(issueDate: string) {
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "a@b.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch." as const, unitPrice: 10_000, taxRate: 1900 }],
    });
  }

  it("zählt offene Umsätze, Belege „neu“ und Entwürfe im Zeitraum; Belege ohne Datum immer, Ende ausschließend", async () => {
    const { accountId } = await bank.importStatement(
      actor,
      dkbCsv(GIRO, [
        ["28.02.26", "vor dem Zeitraum", "-10,00"],
        ["02.03.26", "Hosting", "-20,00"],
        ["10.03.26", "Hosting", "-30,00"],
        ["15.03.26", "Kunde A", "100,00"],
        ["16.03.26", "Kunde B", "200,00"],
        ["01.04.26", "nach dem Zeitraum", "-40,00"],
      ]),
      null,
    );
    // Ein zugeordneter Umsatz ist erledigt, auch ohne Beleg (bankOpenAmountSql)
    const [b] = await sql<{ id: string }[]>`select id from bank_transactions where amount = -2000 and bank_account_id = ${accountId}`;
    await bank.allocate(actor, { kind: "ustVorauszahlung", transactionId: b!.id, amount: -2_000 });
    await beleg("2026-03-05");
    await beleg("2026-04-01");
    await beleg(null);
    await entwurf("2026-03-31");
    await entwurf("2026-04-01");

    expect(await offen.offeneVorgaenge("2026-03-01", "2026-04-01")).toEqual({ ausgaben: 1, eingaenge: 2, belege: 2, rechnungsentwuerfe: 1 });
    expect(await offen.offeneVorgaenge("2026-01-01", "2026-02-01")).toEqual({ ausgaben: 0, eingaenge: 0, belege: 1, rechnungsentwuerfe: 0 });
  }, 60_000);

  it("Vorlagegrundlagen zählen nicht als offene Belege, auch ohne Belegdatum (#3298)", async () => {
    await beleg("2026-03-05");
    await beleg(null);
    await sql`insert into documents (sha256, filename, mime_type, size, document_date, abgelegt_am, abgelegt_grund) values
      ('abgelegt-mit-datum', 'a.pdf', 'application/pdf', 1, '2026-03-05', now(), 'kein_buchungsbeleg'),
      ('abgelegt-ohne-datum', 'b.pdf', 'application/pdf', 1, null, now(), 'kein_buchungsbeleg')`;
    const hinweis = { rechnungsnummer: "", vertragsnummer: [], kuenftigeForderung: false, abschlagszahlung: false, keinBeleg: true };
    await sql`insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values ('Wasser', 'Nordlicht', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', 'vorlage-sha', 'vertrag.pdf', 'application/pdf', 100),
             ('Gas', 'Nordlicht', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', 'vorlage-sha-2', 'vertrag2.pdf', 'application/pdf', 100)`;
    await sql`insert into documents (sha256, filename, mime_type, size, document_date, extracted_by, extraction_status, extraction) values
      ('vorlage-sha', 'c.pdf', 'application/pdf', 1, '2026-03-05', 'ki', 'fertig', ${JSON.stringify(hinweis)}::jsonb),
      ('vorlage-sha-2', 'd.pdf', 'application/pdf', 1, null, 'ki', 'fertig', ${JSON.stringify(hinweis)}::jsonb)`;

    // Neu mit Datum und neu ohne Datum zählen; abgelegt und in Vorlage übernommen nicht
    expect((await offen.offeneVorgaenge("2026-03-01", "2026-04-01")).belege).toBe(2);
    // Ohne Belegdatum zählt ein offener Beleg immer, eine Vorlagegrundlage auch dann nicht
    expect((await offen.offeneVorgaenge("2026-01-01", "2026-02-01")).belege).toBe(1);
  }, 60_000);

  it("Abdeckung: spätestes Importende oder letzter Umsatz; mit Rücklagekonten, ohne private, ausgeschlossene und stillgelegte", async () => {
    // Auszug bis Monatsende, letzter Umsatz am 20.: Der Auszug sagt, dass danach nichts kam
    const giro = await bank.importStatement(actor, dkbCsv(GIRO, [["20.03.26", "Hosting", "-20,00"]], "01.03.2026 - 31.03.2026"), null);
    // Ohne Zeitraum im Auszug reicht er bis zum letzten Umsatz
    const visa = await bank.importStatement(actor, dkbCsv("DE89 3704 0044 0532 0130 00", [["12.03.26", "Hosting", "-20,00"]]), null);
    const privat = await bank.importStatement(actor, dkbCsv("DE02 1001 0010 0006 8201 01", [["01.03.26", "Miete", "-500,00"]]), null);
    const ruecklage = await bank.importStatement(actor, dkbCsv("DE02 5001 0517 0137 1471 85", [["01.03.26", "Rücklage", "500,00"]]), null);
    const fremd = await bank.importStatement(actor, dkbCsv("DE75 5121 0800 1245 1261 99", [["01.03.26", "fremd", "5,00"]]), null);
    await bank.updateAccount(actor, { id: privat.accountId, name: "Privat", purpose: "privat" });
    await bank.updateAccount(actor, { id: ruecklage.accountId, name: "Rücklage", purpose: "ruecklage" });
    await bank.updateAccount(actor, { id: giro.accountId, name: "Girokonto", purpose: "geschaeft" });
    await bank.updateAccount(actor, { id: visa.accountId, name: "Visa", purpose: "steuer" });
    await bank.excludeAccount(actor, fremd.accountId);
    const leer = await bank.createAccount(actor, { name: "Tagesgeld", iban: "DE44 5001 0517 5407 3249 31" });
    const alt = await bank.createAccount(actor, { name: "Altes Konto", iban: "DE91 1000 0000 0123 4567 89" });
    await bank.closeAccount(actor, { id: alt.id, closedOn: "2026-02-28" });

    expect(await offen.kontoAbdeckung()).toEqual([
      { id: giro.accountId, name: "Girokonto", bis: "2026-03-31", monatlich: false },
      // Rücklagekonten buchen auf 1200/1800, ihre Zinsen sind Betriebseinnahmen
      { id: ruecklage.accountId, name: "Rücklage", bis: "2026-03-01", monatlich: false },
      { id: leer.id, name: "Tagesgeld", bis: null, monatlich: false },
      { id: visa.accountId, name: "Visa", bis: "2026-03-12", monatlich: false },
    ]);
  }, 60_000);

  it("Abdeckung mit Abruf: der Tag vor dem letzten erfolgreichen Abruf, in Berlin; nach einem Fehler nur der Import", async () => {
    // Der Abruf speichert als Ende nur seinen letzten Umsatz (30.10.), ein Abruf ohne neue Umsätze gar keinen Import
    const stripe = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    const paypal = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    for (const konto of [stripe, paypal])
      await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
        values (${konto.id}, 'abruf.json', 'abc', 'stripe', '2026-10-01', '2026-10-30', 1, 0)`;
    // 23:30 UTC ist in Berlin schon der 24.11.
    await sql`insert into psp_connections (provider, name, account_id, ciphertext, fetch_from, abruf_start, bank_account_id, last_sync_at)
      values ('stripe', 'Stripe', 'acct_beispiel', '\\x00', '2026-11-20', '2026-10-01', ${stripe.id}, '2026-11-23T23:30:00Z')`;
    // Der letzte Anlauf schlug fehl: Der Zeitplan setzt last_sync_at trotzdem, abgerufen ist damit nichts
    await sql`insert into psp_connections (provider, name, account_id, ciphertext, fetch_from, abruf_start, bank_account_id, last_sync_at, last_error)
      values ('paypal', 'PayPal', 'HAENDLER1', '\\x00', '2026-11-20', '2026-10-01', ${paypal.id}, '2026-11-24T10:00:00Z', 'Abruf fehlgeschlagen: 503')`;

    expect(await offen.kontoAbdeckung()).toEqual([
      { id: paypal.id, name: "PayPal", bis: "2026-10-30", monatlich: false },
      { id: stripe.id, name: "Stripe", bis: "2026-11-23", monatlich: false },
    ]);
  }, 60_000);

  it("Abdeckung mit Abruf: ein fehlgeschlagener Anlauf zählt auch nach neuem Schlüssel oder anderem Konto nicht", async () => {
    const psp = await import("../zahlungsdienstleister/index.ts");
    // Der erste Schlüssel geht, der zweite ist abgelaufen; der dritte gehört zum selben Konto bei Stripe, der vierte zu einem anderen
    const acct: Record<string, string> = {
      rk_live_gutaaaaaaaaaaa: "acct_shop",
      rk_live_altaaaaaaaaaaa: "acct_shop",
      rk_live_neuaaaaaaaaaaa: "acct_shop",
      rk_live_andereaaaaaaa: "acct_kurse",
    };
    psp.setStripeClientFactory(
      ({ apiKey }) =>
        ({
          accountId: async () => acct[apiKey],
          balanceTransactions: async () => {
            if (apiKey !== "rk_live_gutaaaaaaaaaaa") throw new Error("401 abgelaufen");
            return [];
          },
        }) as unknown as StripeClient,
    );
    const konto = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    const eingabe = { provider: "stripe", name: "Stripe", bankAccountId: konto.id, fetchFrom: "2026-10-01" } as const;
    const { id } = await psp.speichereVerbindung(actor, { ...eingabe, eingabe: { apiKey: "rk_live_gutaaaaaaaaaaa" } });
    expect((await psp.abrufen(actor, id, new Date("2026-11-20T10:00:00Z"))).error).toBeNull();
    // Ein neuer Schlüssel nach einem erfolgreichen Abruf lässt die Abdeckung stehen
    await psp.speichereVerbindung(actor, { ...eingabe, id, eingabe: { apiKey: "rk_live_altaaaaaaaaaaa" } });
    expect(await offen.kontoAbdeckung()).toEqual([{ id: konto.id, name: "Stripe", bis: "2026-11-19", monatlich: false }]);
    // Der Zeitplan setzt last_sync_at auch nach dem Fehler
    expect((await psp.runDuePspSyncs(new Date("2026-11-24T10:00:00Z"))).errors).toHaveLength(1);
    expect(await offen.kontoAbdeckung()).toEqual([{ id: konto.id, name: "Stripe", bis: null, monatlich: false }]);
    // Der neue Schlüssel löscht den Fehler, abgerufen ist damit noch nichts
    await psp.speichereVerbindung(actor, { ...eingabe, id, eingabe: { apiKey: "rk_live_neuaaaaaaaaaaa" } });
    expect(await offen.kontoAbdeckung()).toEqual([{ id: konto.id, name: "Stripe", bis: null, monatlich: false }]);
    // Ein anderes Konto beim Anbieter, auch nach einem erfolgreichen Abruf: Der war für das bisherige
    await psp.speichereVerbindung(actor, { ...eingabe, id, eingabe: { apiKey: "rk_live_gutaaaaaaaaaaa" } });
    expect((await psp.abrufen(actor, id, new Date("2026-11-22T10:00:00Z"))).error).toBeNull();
    expect(await offen.kontoAbdeckung()).toEqual([{ id: konto.id, name: "Stripe", bis: "2026-11-21", monatlich: false }]);
    await psp.speichereVerbindung(actor, { ...eingabe, id, eingabe: { apiKey: "rk_live_andereaaaaaaa" } });
    expect(await offen.kontoAbdeckung()).toEqual([{ id: konto.id, name: "Stripe", bis: null, monatlich: false }]);
  }, 60_000);

  /** Ein Import, wie ihn ein Abruf speichert: als Ende sein letzter Umsatz */
  async function abrufImport(bankAccountId: string, format: string, periodTo: string) {
    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
      values (${bankAccountId}, 'abruf.json', ${crypto.randomUUID()}, ${format}, '2026-10-01', ${periodTo}, 1, 0)`;
  }

  async function etsyVerbindung(lastSyncAt: string | null, lastError: string | null) {
    await sql`insert into etsy_connections (keystring, shop_id, shop_name, ciphertext, fetch_from, abruf_start, last_sync_at, last_error)
      values ('beispielschluessel', '4711', 'Nordlicht Shop', '\\x00', '2026-11-16', '2026-10-01', ${lastSyncAt}, ${lastError})`;
  }

  it("Abdeckung mit Etsy-Abruf: der Tag vor dem letzten erfolgreichen Abruf, nur für das Konto, in das er schreibt (#2096)", async () => {
    // Letzter Verkauf am 16.11.; der Abruf am Abend des 23.11. (in Berlin schon der 24.) brachte nichts Neues
    const etsy = await bank.createProviderAccount(actor, { name: "Etsy", provider: "etsy" });
    await abrufImport(etsy.id, "etsy", "2026-11-16");
    // Ein zweites Etsy-Konto bekommt nichts vom Abruf (providerAccount in etsy/import.ts)
    const zweites = await bank.createProviderAccount(actor, { name: "Etsy 2", provider: "etsy" });
    await abrufImport(zweites.id, "etsy", "2026-11-02");
    await etsyVerbindung("2026-11-23T23:30:00Z", null);

    expect(await offen.kontoAbdeckung()).toEqual([
      { id: etsy.id, name: "Etsy", bis: "2026-11-23", monatlich: false },
      { id: zweites.id, name: "Etsy 2", bis: "2026-11-02", monatlich: false },
    ]);

    // Nach einem Fehler setzt der Zeitplan last_sync_at trotzdem: Dann zählt nur der Import
    await sql`update etsy_connections set last_error = 'Abruf fehlgeschlagen: 503'`;
    expect((await offen.kontoAbdeckung())[0]).toEqual({ id: etsy.id, name: "Etsy", bis: "2026-11-16", monatlich: false });
  }, 60_000);

  it("Abdeckung eines Etsy-Kontos nur mit CSV-Import: wie bisher, ohne Verbindung zählt kein Abruf (#2096)", async () => {
    const etsy = await bank.createProviderAccount(actor, { name: "Etsy", provider: "etsy" });
    await abrufImport(etsy.id, "etsy-csv", "2026-11-16");
    expect(await offen.kontoAbdeckung()).toEqual([{ id: etsy.id, name: "Etsy", bis: "2026-11-16", monatlich: false }]);
  }, 60_000);

  it("Abdeckung mit Store-Abruf: App Store bis covered_to nach einem erfolgreichen Abruf, Google Play nur mit Berichten (#2096)", async () => {
    // App Store, Abruf am 10.01.2027: Bericht für August gebucht; September ohne Bericht liegt hinter der Frist von drei
    // Monaten (APPLE_GRACE_MONTHS) und gilt als ohne Verkäufe; Oktober fehlt noch, dort beginnt der nächste Abruf
    const apple = await bank.createProviderAccount(actor, { name: "App Store", provider: "appstore" });
    await abrufImport(apple.id, "appstore", "2026-08-31");
    // Google Play zieht fetch_from nicht weiter (stores/sync.ts): Es zählt nur der Bericht, auch bei einem späteren ersten Monat
    const google = await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" });
    await abrufImport(google.id, "googleplay", "2026-11-30");
    await sql`insert into store_connections (store, config, ciphertext, fetch_from, covered_to, last_sync_at, last_error) values
      ('googleplay', '{"store":"googleplay"}', '\\x00', '2027-01-01', null, '2027-01-10T08:00:00Z', null),
      ('appstore', '{"store":"appstore"}', '\\x00', '2026-10-01', '2026-09-30', '2027-01-10T08:00:00Z', null)`;

    expect(await offen.kontoAbdeckung()).toEqual([
      { id: apple.id, name: "App Store", bis: "2026-09-30", monatlich: true },
      { id: google.id, name: "Google Play", bis: "2026-11-30", monatlich: true },
    ]);

    // Nach einem Fehler zählt nur der gebuchte Bericht
    await sql`update store_connections set last_error = 'Abruf fehlgeschlagen: 401' where store = 'appstore'`;
    expect(await offen.kontoAbdeckung()).toContainEqual({ id: apple.id, name: "App Store", bis: "2026-08-31", monatlich: true });

    // Eingerichtet, aber noch kein Monat lückenlos abgerufen: fetch_from ist nur der gewählte erste Monat
    await sql`update store_connections set last_sync_at = null, covered_to = null, last_error = null`;
    expect(await offen.kontoAbdeckung()).toContainEqual({ id: apple.id, name: "App Store", bis: "2026-08-31", monatlich: true });
  }, 60_000);

  it("App Store: ein später gewählter erster Monat holt einen fehlenden Bericht nicht herbei, weder beim Speichern noch beim nächsten Abruf (#2096)", async () => {
    const stores = await import("../stores/index.ts");
    const abfragen: string[] = [];
    stores.setStoreClientFactories({
      googleplay: () => ({ listEarnings: async () => [], download: async () => new Uint8Array() }),
      appstore: () => ({
        financeDetail: async (periode) => {
          abfragen.push(periode);
          return null;
        },
      }),
    });
    const apple = await bank.createProviderAccount(actor, { name: "App Store", provider: "appstore" });
    await abrufImport(apple.id, "appstore", "2026-08-31");
    const zugang = {
      store: "appstore" as const,
      issuerId: "57246542-96fe-1a63-e053-0824d011072a",
      keyId: "2X9R4HXF34",
      vendorNumber: "85012345",
    };
    const { generateKeyPairSync } = await import("node:crypto");
    const privateKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    await stores.saveStoreConnection(actor, { ...zugang, privateKey, fetchFrom: "2026-10" });
    // Der letzte Abruf war erfolgreich; Oktober ist der nächste offene Monat, der Bericht für September und November fehlt noch
    await sql`update store_connections set last_sync_at = '2026-11-10T08:00:00Z', covered_to = '2026-09-30' where store = 'appstore'`;
    const november = { von: "2026-11-01", bis: "2026-11-30" };
    const nurBis = async () => core.kontenNurBis(await offen.kontoAbdeckung(), november, "2026-12-10").map((k) => k.name);
    expect(await nurBis()).toEqual(["App Store"]);

    // Einstellungen: Dezember als neuer erster Monat. Zwischen Oktober und Dezember wurde nichts abgefragt
    await stores.saveStoreConnection(actor, { ...zugang, fetchFrom: "2026-12" });
    expect((await offen.kontoAbdeckung())[0]!.bis).toBe("2026-09-30");
    expect(await nurBis()).toEqual(["App Store"]);

    // Auch der reguläre Abruf danach fragt keinen Monat vor Dezember ab und darf die Lücke nicht schließen
    abfragen.length = 0;
    await stores.syncStore(actor, "appstore", new Date("2026-12-10T08:00:00Z"));
    expect(abfragen).toEqual([]);
    expect((await offen.kontoAbdeckung())[0]!.bis).toBe("2026-09-30");
    expect(await nurBis()).toEqual(["App Store"]);
  }, 60_000);

  it("Google Play: ein später gewählter erster Monat ändert die Abdeckung nicht, sie kommt nur aus den Berichten (#2096)", async () => {
    const stores = await import("../stores/index.ts");
    stores.setStoreClientFactories({
      googleplay: () => ({ listEarnings: async () => [], download: async () => new Uint8Array() }),
      appstore: () => ({ financeDetail: async () => null }),
    });
    const google = await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" });
    await abrufImport(google.id, "googleplay", "2026-08-31");
    const { generateKeyPairSync } = await import("node:crypto");
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "haben@projekt.iam.gserviceaccount.com", private_key: privateKey });
    const zugang = { store: "googleplay" as const, bucket: "gs://pubsite_prod_rev_0123/" };
    await stores.saveStoreConnection(actor, { ...zugang, serviceAccountJson, fetchFrom: "2026-10" });
    await sql`update store_connections set last_sync_at = '2026-11-10T08:00:00Z' where store = 'googleplay'`;
    await stores.saveStoreConnection(actor, { ...zugang, fetchFrom: "2026-12" });
    await stores.syncStore(actor, "googleplay", new Date("2026-12-10T08:00:00Z"));
    expect((await offen.kontoAbdeckung())[0]!.bis).toBe("2026-08-31");
  }, 60_000);

  it("Abdeckung mit Abruf: ist das älteste Konto des Anbieters ausgeschlossen, zählt das nächste, in das der Abruf schreibt (#2096)", async () => {
    const etsyAlt = await bank.createProviderAccount(actor, { name: "Etsy alt", provider: "etsy" });
    const etsy = await bank.createProviderAccount(actor, { name: "Etsy", provider: "etsy" });
    const appleAlt = await bank.createProviderAccount(actor, { name: "App Store alt", provider: "appstore" });
    const apple = await bank.createProviderAccount(actor, { name: "App Store", provider: "appstore" });
    await sql`update bank_accounts set excluded_at = now() where id in (${etsyAlt.id}, ${appleAlt.id})`;
    await etsyVerbindung("2026-11-23T10:00:00Z", null);
    await sql`insert into store_connections (store, config, ciphertext, fetch_from, covered_to, last_sync_at) values
      ('appstore', '{"store":"appstore"}', '\\x00', '2026-12-01', '2026-11-30', '2026-12-10T08:00:00Z')`;
    expect(await offen.kontoAbdeckung()).toEqual([
      { id: apple.id, name: "App Store", bis: "2026-11-30", monatlich: true },
      { id: etsy.id, name: "Etsy", bis: "2026-11-22", monatlich: false },
    ]);
  }, 60_000);
});
