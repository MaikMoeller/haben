import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Geldtransit mit frei gewählter Gegenbuchung (#2094): Mit einem Konto „Anderer Zahlungsdienstleister“ (sonstige) passt nie
 * eine Gegenpartei. Wählt die Person die Gegenbuchung selbst, bucht Haben beide Seiten über das Geldtransitkonto; die
 * Prüfung der Gegenpartei für PayPal, Stripe und Co. bleibt für den Vorschlag. Nur Testdaten.
 */

const GESCHAEFT_IBAN = "DE12120300001234567890";

const VARIANTEN = [
  ["SKR03", "soll", "1360", "1200", "1361"],
  ["SKR04", "ist", "1460", "1800", "1461"],
] as const;

describe.skipIf(!testDatabaseUrl)("Geldtransit mit freier Wahl der Gegenbuchung (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let geschaeft: string;
  let sonstige: string;
  let zweite: string;
  let paypal: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: string, versteuerung: string) {
    await leeren(sql)`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', ${GESCHAEFT_IBAN}, ${versteuerung}, ${kontenrahmen}, 14, 'einzelunternehmen', false)`;
    const [konto] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose)
      values ('Geschäftskonto', ${GESCHAEFT_IBAN}, 'geschaeft') returning id`;
    geschaeft = konto!.id;
    sonstige = (await bank.createProviderAccount(actor, { name: "Marktplatz", provider: "sonstige" })).id;
    zweite = (await bank.createProviderAccount(actor, { name: "Zahlungsdienst", provider: "sonstige" })).id;
    paypal = (await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" })).id;
  }

  let folge = 0;
  /** Ein Umsatz mit Betrag in Cent; `datum` als ISO */
  async function umsatz(konto: string, datum: string, betrag: number, name = "Gegenpartei", zweck = "Übertrag", referenz: string | null = null) {
    folge++;
    const [quelle] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, ${`datei-${folge}`}, ${`hash-${folge}`}, 'enablebanking', 1, 0) returning id`;
    const [row] = await sql<
      { id: string }[]
    >`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, bank_reference, dedup_hash)
      values (${konto}, ${quelle!.id}, ${datum}, ${betrag}, ${name}, ${zweck}, ${referenz}, ${`dedup-${folge}`}) returning id`;
    return row!.id;
  }

  const transitSumme = async (transit: string) =>
    (
      await sql<{ n: number }[]>`select coalesce(sum(l.debit - l.credit), 0)::int as n
        from journal_lines l join journal_entries e on e.id = l.entry_id
       where e.source_type = 'allocation' and l.account = ${transit}`
    )[0]!.n;
  /** Soll minus Haben je Konto über alle Buchungen der Zuordnungen, von Hand gegengerechnet */
  const salden = async () =>
    Object.fromEntries(
      (
        await sql<{ account: string; n: number }[]>`select l.account, sum(l.debit - l.credit)::int as n
          from journal_lines l join journal_entries e on e.id = l.entry_id
         where e.source_type = 'allocation' group by l.account order by l.account`
      ).map((r) => [r.account, r.n]),
    );
  const zugeordnet = async () => (await sql<{ n: number }[]>`select count(*)::int as n from allocations`)[0]!.n;

  it.each(VARIANTEN)(
    "Geschäftskonto und Konto „sonstige“: freie Wahl bucht beide Seiten über %s-Geldtransit (%s-Versteuerung, Konto %s)",
    async (kontenrahmen, versteuerung, transit, bankKonto, verrechnung) => {
      await firma(kontenrahmen, versteuerung);
      const ausgang = await umsatz(geschaeft, "2026-02-05", -100_000, "Marktplatz GmbH", "Auszahlung");
      const eingang = await umsatz(sonstige, "2026-02-05", 100_000, "Auszahlung", "Auszahlung an Bank");

      // Ohne freie Wahl bleibt es bei der Prüfung der Gegenpartei, das Konto „sonstige“ hat kein Muster
      await expect(bank.allocateTransfer(actor, { transactionId: ausgang, counterpartId: eingang })).rejects.toThrow(/nicht der Zahlungsdienstleister/);
      expect(await zugeordnet()).toBe(0);

      // Von beiden Seiten aus wählbar
      expect((await bank.freieGegenbuchungen(eingang)).map((c) => c.id)).toEqual([ausgang]);
      expect((await bank.freieGegenbuchungen(ausgang)).map((c) => c.id)).toEqual([eingang]);

      await bank.allocateTransfer(actor, { transactionId: eingang, counterpartId: ausgang, freeChoice: true });
      expect(await zugeordnet()).toBe(2);
      expect(await transitSumme(transit)).toBe(0);
      // Abgang −1.000,00 € vom Geschäftskonto, Zugang +1.000,00 € im Verrechnungskonto des Dienstleisters
      expect(await salden()).toEqual({ [bankKonto]: -100_000, [transit]: 0, [verrechnung]: 100_000 });
      expect((await sql`select 1 from journal_entries where source_type = 'allocation'`).length).toBe(2);
      expect((await bank.freieGegenbuchungen(eingang)).length).toBe(0);
    },
    30_000,
  );

  it.each(VARIANTEN)(
    "zwei Konten „sonstige“: freie Wahl bucht beide Seiten über das Geldtransitkonto (%s, %s, Konto %s)",
    async (kontenrahmen, versteuerung, transit) => {
      await firma(kontenrahmen, versteuerung);
      const aus = await umsatz(sonstige, "2026-02-05", -25_050, "Zahlungsdienst", "Umbuchung");
      const ein = await umsatz(zweite, "2026-02-09", 25_050, "Marktplatz", "Umbuchung");
      await expect(bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein })).rejects.toThrow(/Bankkonto/);
      await bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein, freeChoice: true });
      expect(await zugeordnet()).toBe(2);
      expect(await transitSumme(transit)).toBe(0);
    },
  );

  it("ein Einkauf mit Gegenpartei „PayPal“ auf der Bank wird nicht von selbst mit einer Bewegung verbunden", async () => {
    await firma("SKR03", "soll");
    const einkauf = await umsatz(geschaeft, "2026-02-05", -4_990, "PayPal (Europe) S.a r.l.", "Einkauf Werkzeug");
    // Eine Bewegung über denselben Betrag im Konto „sonstige“: kein Vorschlag, die Gegenpartei nennt kein Muster
    const bewegung = await umsatz(sonstige, "2026-02-05", 4_990, "Marktplatz", "Zahlungseingang");
    const detail = await bank.transactionDetail(einkauf);
    expect(detail?.direct?.counterpart ?? null).toBeNull();
    // Im PayPal-Konto ohne Gegenstück ebenso: eine mit PayPal bezahlte Rechnung ist kein Geldtransit
    const ohneGegenstueck = await bank.transactionDetail(await umsatz(geschaeft, "2026-03-05", -1_200, "PayPal (Europe) S.a r.l.", "Einkauf Kabel"));
    expect(ohneGegenstueck?.direct?.counterpart ?? null).toBeNull();
    await expect(bank.allocateTransfer(actor, { transactionId: einkauf, counterpartId: bewegung })).rejects.toThrow();
    expect(await zugeordnet()).toBe(0);
  });

  it("der Vorschlag mit Namensmuster bleibt: Auszahlung von PayPal findet ihre Gegenbuchung ohne freie Wahl", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(paypal, "2026-02-05", -30_000, "Auszahlung", "Auszahlung auf Bank");
    const ein = await umsatz(geschaeft, "2026-02-06", 30_000, "PayPal (Europe) S.a r.l.", "PayPal Auszahlung");
    expect((await bank.transactionDetail(aus))?.direct?.counterpart?.id).toBe(ein);
    await bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein });
    expect(await zugeordnet()).toBe(2);
  });

  it("die Detailansicht nennt freie Gegenbuchungen nur, wo es keinen Vorschlag gibt", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000, "Marktplatz GmbH");
    const ein = await umsatz(sonstige, "2026-02-05", 100_000, "Auszahlung");
    const detail = await bank.transactionDetail(aus);
    expect(detail?.freieGegenbuchungen).toEqual([expect.objectContaining({ id: ein, amount: 100_000, kontoName: "Marktplatz", bookingDate: "2026-02-05" })]);
    // Ohne Umsatz über denselben Betrag auf einem anderen Konto bietet die Detailansicht nichts an
    const anderer = await umsatz(geschaeft, "2026-02-05", -100_001, "Marktplatz GmbH");
    expect((await bank.transactionDetail(anderer))?.freieGegenbuchungen).toEqual([]);
    // Mit Vorschlag (Auszahlung von PayPal) braucht es die Wahl nicht
    const paypalAus = await umsatz(paypal, "2026-02-05", -30_000, "Auszahlung", "Auszahlung auf Bank");
    await umsatz(geschaeft, "2026-02-06", 30_000, "PayPal (Europe) S.a r.l.", "PayPal Auszahlung");
    expect((await bank.transactionDetail(paypalAus))?.freieGegenbuchungen).toEqual([]);
  });

  it("lehnt auch bei freier Wahl ab: anderer Betrag, mehr als fünf Tage, nicht ganz offen, zwei Bankkonten, Teile einer Auszahlung", async () => {
    await firma("SKR03", "soll");
    const zweitesBank = (
      await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose)
      values ('Rücklagen', 'DE02120300000000202051', 'ruecklage') returning id`
    )[0]!.id;
    const wahl = (transactionId: string, counterpartId: string) => bank.allocateTransfer(actor, { transactionId, counterpartId, freeChoice: true });
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000);

    await expect(wahl(aus, await umsatz(sonstige, "2026-02-05", 99_999))).rejects.toThrow(/Betrag/);
    await expect(wahl(aus, await umsatz(sonstige, "2026-02-11", 100_000))).rejects.toThrow(/fünf Tage/);
    await expect(wahl(aus, await umsatz(zweitesBank, "2026-02-05", 100_000))).rejects.toThrow(/Zahlungsdienstleister/);
    // Teile einer Auszahlung gibt es nur im Vorschlag
    const teil1 = await umsatz(sonstige, "2026-02-05", 60_000, "Shop", "Auszahlung", "payout-77|1");
    const teil2 = await umsatz(sonstige, "2026-02-05", 40_000, "Shop", "Auszahlung", "payout-77|2");
    await expect(bank.allocateTransfer(actor, { transactionId: aus, counterpartId: teil1, payoutIds: [teil2], freeChoice: true })).rejects.toThrow(
      /genau zwei Umsätze/,
    );
    expect(await zugeordnet()).toBe(0);

    // Schon zugeordnet: die zweite Wahl scheitert, nichts wird doppelt gebucht
    const gegen = await umsatz(sonstige, "2026-02-04", 100_000);
    await wahl(aus, gegen);
    const nochmal = await umsatz(zweite, "2026-02-05", 100_000);
    await expect(wahl(aus, nochmal)).rejects.toThrow(/ganz offen/);
    expect(await zugeordnet()).toBe(2);
  });
});
