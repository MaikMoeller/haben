import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { auszugImportieren, auszugZeile, lastschriftFirma } from "../auswertungen/test-lastschriften.ts";

/** Läuft in der Automatik zwischen der Prüfung einer Rückgabe und ihrer Buchung */
let vorDerBuchung: (() => Promise<void>) | undefined;
vi.mock("../buchhaltung/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../buchhaltung/index.ts")>();
  return {
    ...original,
    periodReported: async (...args: Parameters<typeof original.periodReported>) => {
      const dazwischen = vorDerBuchung;
      vorDerBuchung = undefined;
      await dazwischen?.();
      return original.periodReported(...args);
    },
  };
});

/*
 * Eindeutig erkannte Rücklastschriften ohne Klick buchen (#3603), an Konten mit eingeschalteter Zuordnung. Gebucht wird
 * über `allocateDirectDebitReturn`, also wie mit „Rechnung wieder öffnen“.
 */

describe.skipIf(!testDatabaseUrl)("Rücklastschriften automatisch zuordnen (Postgres, #3603)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  const actor = "test-user";
  const KUNDE = "DE02120300000000202051";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const automatik = (id: string, ein: boolean) => bank.updateAccount(actor, { id, name: "Geschäftskonto", autoAllocationEnabled: ein });
  const umsatzAm = async (tag: string) => (await sql<{ id: string }[]>`select id from bank_transactions where booking_date = ${tag}`)[0]!.id;
  const zuordnungen = (umsatzId: string) =>
    sql<{ id: string; kind: string; amount: number }[]>`select id, kind, amount from allocations where transaction_id = ${umsatzId} order by amount`;
  const offen = async (invoiceId: string) => {
    const [zeile] = await sql<{ gross: number }[]>`select gross from invoices where id = ${invoiceId}`;
    return Number(zeile!.gross) - ((await invoices.invoicePayments([invoiceId])).get(invoiceId) ?? 0);
  };
  const salden = async () =>
    Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );
  const ruecklastschrift = (nummer: string | null, betrag = "-300,50", tag = "20.11.26") =>
    auszugZeile(tag, `RUECKLASTSCHRIFT AM04 KD-1042-01 Rechnung ${nummer}`, betrag, false);

  /** Beide Rechnungen eingezogen und die Sammelgutschrift vom 16.11. aufgeteilt */
  async function eingezogen({
    ein = true,
    rahmen = "SKR03",
    versteuerung = "soll",
  }: {
    ein?: boolean;
    rahmen?: "SKR03" | "SKR04";
    versteuerung?: "ist" | "soll";
  } = {}) {
    const firma = await lastschriftFirma(sql, rahmen, versteuerung);
    await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
    await bank.allocateDirectDebitBatch(actor, await umsatzAm("2026-11-16"));
    if (ein) await automatik(firma.accountId, true);
    return firma;
  }

  /** Bleibt ein Vorschlag: nichts gebucht, die Rechnung weiter bezahlt, der Knopf weiter da */
  async function bleibtVorschlag(invoiceId: string, tag = "2026-11-20") {
    const umsatzId = await umsatzAm(tag);
    expect(await zuordnungen(umsatzId)).toEqual([]);
    expect(await offen(invoiceId)).toBe(0);
    expect((await bank.transactionDetail(umsatzId))?.lastschrift).toMatchObject({ kind: "ruecklastschrift", invoiceId });
  }

  for (const [rahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`${rahmen}, ${versteuerung}: bucht beim Import wie „Rechnung wieder öffnen“, mit Entgelt als Aufteilung`, async () => {
      const vonHand = await eingezogen({ ein: false, rahmen, versteuerung });
      await auszugImportieren([ruecklastschrift(vonHand.a.number)]);
      await bank.allocateDirectDebitReturn(actor, await umsatzAm("2026-11-20"));
      const erwartet = await salden();

      const { a, b } = await eingezogen({ rahmen, versteuerung });
      await auszugImportieren([ruecklastschrift(a.number)]);
      const umsatzId = await umsatzAm("2026-11-20");
      expect(await zuordnungen(umsatzId)).toMatchObject([{ amount: -29_750 }, { kind: "gebuehren", amount: -300 }]);
      const [teile] = await sql`select count(distinct split_id)::int as n, count(split_id)::int as mit from allocations where transaction_id = ${umsatzId}`;
      expect(teile).toEqual({ n: 1, mit: 2 });
      expect(await salden()).toEqual(erwartet);
      expect(await offen(a.id)).toBe(29_750);
      expect(await offen(b.id)).toBe(0);
      // Ist: Die Umsatzsteuer der Rechnung ist wieder nicht fällig, nur die der bezahlten (19,00 €) bleibt es
      if (versteuerung === "ist") expect(erwartet[rahmen === "SKR03" ? "1776" : "3806"]).toBe(-1_900);
      // Kette und Siegel; die Zeilen der vorigen Fälle fehlen, weil das Einrichten die Tabellen leert
      const befunde = await sql`select * from haben_integrity_problems(10000) p where p.art = 'kette' or p.zeile in (
        select id::text from allocations union all select id::text from journal_entries union all select id::text from invoices)`;
      expect(befunde).toEqual([]);
    }, 60_000);
  }

  it("ohne den Schalter bleibt sie ein Vorschlag; danach eingeschaltet bucht der stündliche Lauf", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number)]);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen({ einmalMelden: true })).toEqual({ gebucht: 1, fehler: [] });
    expect(await offen(a.id)).toBe(29_750);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
  });

  it("steht unter system:bank-zuordnung im Protokoll, in Liste und Details als automatisch, und wird nach dem Aufheben nicht wieder gebucht", async () => {
    const { a, accountId } = await eingezogen();
    await auszugImportieren([ruecklastschrift(a.number)]);
    const umsatzId = await umsatzAm("2026-11-20");
    const teile = await zuordnungen(umsatzId);
    const protokoll = await sql<{ actor: string }[]>`
      select actor from audit_log where table_name = 'allocations' and action = 'INSERT' and row_id in ${sql(teile.map((t) => t.id))}`;
    expect(protokoll.map((p) => p.actor)).toEqual(["system:bank-zuordnung", "system:bank-zuordnung"]);
    expect((await bank.listTransactions(accountId, "alle", "")).find((u) => u.id === umsatzId)?.automatisch).toBe(true);
    expect((await bank.transactionDetail(umsatzId))?.allocations.map((z) => z.automatisch)).toEqual([true, true]);

    await bank.reverseAllocation(actor, teile[0]!.id);
    expect(await offen(a.id)).toBe(0);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await offen(a.id)).toBe(0);
  });

  it("öffnet die Rechnung vor den Eingängen: die neue Zahlung im selben Auszug bezahlt sie wieder", async () => {
    const { a } = await eingezogen();
    await auszugImportieren([ruecklastschrift(a.number), auszugZeile("30.11.26", `Rechnung ${a.number}`, "297,50", true)]);
    expect(await zuordnungen(await umsatzAm("2026-11-20"))).toHaveLength(2);
    expect(await zuordnungen(await umsatzAm("2026-11-30"))).toMatchObject([{ kind: "invoice", amount: 29_750 }]);
    expect(await offen(a.id)).toBe(0);
  });

  it("zwei Abgänge zur selben Lastschrift bleiben beide Vorschläge", async () => {
    const { a } = await eingezogen();
    await auszugImportieren([ruecklastschrift(a.number), ruecklastschrift(a.number, "-297,50", "23.11.26")]);
    await bleibtVorschlag(a.id);
    await bleibtVorschlag(a.id, "2026-11-23");
  });

  it("bucht nichts, wenn zwischen Prüfung und Buchung eine andere Lastschrift passt", async () => {
    const { a, b, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number)]);
    const umsatzId = await umsatzAm("2026-11-20");
    await automatik(accountId, true);
    // Jemand gibt die Lastschrift von a mit einem zweiten Abgang zurück: Danach passt der erste nur noch über die
    // Mandatsreferenz, und zwar zu b
    vorDerBuchung = async () => {
      await auszugImportieren([ruecklastschrift(a.number, "-297,50", "23.11.26")]);
      await bank.allocateDirectDebitReturn(actor, await umsatzAm("2026-11-23"));
    };
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [expect.stringMatching(/andere Lastschrift/)] });
    expect(await zuordnungen(umsatzId)).toEqual([]);
    expect(await offen(b.id)).toBe(0);
  });

  it("nicht mit offenem Dublettenverdacht", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number)]);
    const umsatzId = await umsatzAm("2026-11-20");
    await sql`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${umsatzId}, ${await umsatzAm("2026-11-16")})`;
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await zuordnungen(umsatzId)).toEqual([]);
    expect(await offen(a.id)).toBe(0);
  });

  it("nicht in einen Monat mit gesendeter Voranmeldung; die Überwachung meldet sie einmal", async () => {
    const { a } = await eingezogen();
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 11, 'sent', 0, 0, 0, 0, now())`;
    await auszugImportieren([ruecklastschrift(a.number)]);
    const lauf = await bank.automatischZuordnen({ einmalMelden: true });
    expect(lauf).toEqual({ gebucht: 0, fehler: [expect.stringMatching(/Nordwerk Software GmbH vom 20\.11\.2026.*schon gemeldet/)] });
    expect(await bank.automatischZuordnen({ einmalMelden: true })).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("nicht, wenn eine Überweisung nach der Rückgabe die Rechnung bezahlt hat, solange die Gutschrift noch offen ist", async () => {
    // Die Sammelgutschrift wartet noch auf den Klick, die Lastschrift kam zurück, dann hat der Kunde überwiesen: Die Rechnung
    // ist bezahlt; die Rückgabe gehört zur offenen Gutschrift, nicht zur Überweisung
    const { a, accountId } = await lastschriftFirma(sql, "SKR03", "soll");
    await auszugImportieren([
      auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true),
      ruecklastschrift(a.number),
      auszugZeile("25.11.26", `Rechnung ${a.number}`, "297,50", true),
    ]);
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatzAm("2026-11-25"), invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  /** Sammelgutschrift vom 16.11. noch offen, der Kunde überweist am 18.11. selbst, die Lastschrift kommt am 20.11. zurück */
  async function selbstUeberwiesen(betrag: string, iban: string) {
    const firma = await lastschriftFirma(sql, "SKR03", "soll");
    const ueberweisung = auszugZeile("18.11.26", `Rechnung ${firma.a.number}`, betrag, true).with(7, iban);
    await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true), ueberweisung, ruecklastschrift(firma.a.number)]);
    return { ...firma, ueberwiesen: await umsatzAm("2026-11-18") };
  }

  it("nicht, wenn eine Überweisung vor der Rückgabe die Rechnung bezahlt hat und nicht der Einzug", async () => {
    const { a, accountId, ueberwiesen } = await selbstUeberwiesen("297,50", KUNDE);
    await bank.allocate(actor, { kind: "invoice", transactionId: ueberwiesen, invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("nicht, wenn der Kunde beide Rechnungen mit einer Überweisung bezahlt hat", async () => {
    // Aufgeteilt wie eine Sammelgutschrift, aber vom Konto des Kunden
    const { a, b, accountId, ueberwiesen } = await selbstUeberwiesen("416,50", KUNDE);
    await bank.allocateSplit(actor, {
      transactionId: ueberwiesen,
      parts: [
        { kind: "invoice", invoiceId: a.id, amount: 29_750 },
        { kind: "invoice", invoiceId: b.id, amount: 11_900 },
      ],
    });
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("erkennt die einzelne Gutschrift und die Rückgabe an der Referenz der Lastschrift", async () => {
    const { a, accountId } = await lastschriftFirma(sql, "SKR03", "soll", undefined, (a) => [[a]]);
    const [lastschrift] = await bank.collectedDirectDebits();
    await auszugImportieren([auszugZeile("16.11.26", `EREF+${lastschrift!.endToEndId}`, "297,50", true)]);
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatzAm("2026-11-16"), invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    await auszugImportieren([auszugZeile("20.11.26", `RETURN EREF+${lastschrift!.endToEndId}`, "-300,50", false)]);
    expect(await zuordnungen(await umsatzAm("2026-11-20"))).toHaveLength(2);
    expect(await offen(a.id)).toBe(29_750);
  });

  it("ein zweiter Abgang hält auch auf, wenn er die Lastschrift nur ungenau nennt oder auf einem Konto ohne den Haken liegt", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number), auszugZeile("23.11.26", "RUECKLASTSCHRIFT KD-1042-01", "-330,00", false)]);
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
    const { id: anderes } = await bank.createAccount(actor, { name: "Zweitkonto", iban: "DE02100100100006820101" });
    await sql`alter table bank_transactions disable trigger user`;
    try {
      await sql`update bank_transactions set bank_account_id = ${anderes} where booking_date = '2026-11-23'`;
    } finally {
      await sql`alter table bank_transactions enable trigger user`;
    }
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  for (const [von, iban] of [
    ["von einem anderen Konto", "DE02100100100006820101"],
    ["ohne IBAN im Auszug", ""],
  ] as const) {
    it(`nicht, wenn der Kunde beide Rechnungen zusammen ${von} überwiesen hat und die Gutschrift noch offen ist`, async () => {
      const { a, b, accountId, ueberwiesen } = await selbstUeberwiesen("416,50", iban);
      await bank.allocateSplit(actor, {
        transactionId: ueberwiesen,
        parts: [
          { kind: "invoice", invoiceId: a.id, amount: 29_750 },
          { kind: "invoice", invoiceId: b.id, amount: 11_900 },
        ],
      });
      await automatik(accountId, true);
      expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
      await bleibtVorschlag(a.id);
    });
  }

  it("nicht, wenn der Kunde selbst überweist und dabei die Referenz der Lastschrift nennt", async () => {
    const { a, accountId } = await lastschriftFirma(sql, "SKR03", "soll");
    const { endToEndId } = (await bank.collectedDirectDebits()).find((i) => i.invoiceId === a.id)!;
    await auszugImportieren([
      auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true),
      auszugZeile("18.11.26", `Ersatz für ${endToEndId}`, "297,50", true).with(7, KUNDE),
    ]);
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatzAm("2026-11-18"), invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    await auszugImportieren([auszugZeile("20.11.26", `RUECKLASTSCHRIFT AM04 ${endToEndId}`, "-300,50", false)]);
    await bleibtVorschlag(a.id);
  });

  it("nicht, wenn der Kunde selbst überwiesen hat und die doppelte Gutschrift auf Geldtransit liegt", async () => {
    const { a, b, accountId, ueberwiesen } = await selbstUeberwiesen("416,50", "");
    await bank.allocateSplit(actor, {
      transactionId: ueberwiesen,
      parts: [
        { kind: "invoice", invoiceId: a.id, amount: 29_750 },
        { kind: "invoice", invoiceId: b.id, amount: 11_900 },
      ],
    });
    await bank.allocate(actor, { kind: "geldtransit", transactionId: await umsatzAm("2026-11-16"), amount: 41_650 });
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("CAMT mit Einzelposten: bucht die Rückgabe am Buchungstext", async () => {
    const { a, accountId } = await lastschriftFirma(sql, "SKR03", "soll", undefined, (a) => [[a]]);
    await automatik(accountId, true);
    const { endToEndId } = (await bank.collectedDirectDebits())[0]!;
    const eintrag = (richtung: "CRDT" | "DBIT", tag: string, betrag: string, details: string) =>
      `<Ntry><Amt Ccy="EUR">${betrag}</Amt><CdtDbtInd>${richtung}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${tag}</Dt></BookgDt>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>IDDT</Cd><SubFmlyCd>ESDD</SubFmlyCd></Fmly></Domn></BkTxCd><NtryDtls><TxDtls>${details}</TxDtls></NtryDtls></Ntry>`;
    const posten = `<Refs><EndToEndId>${endToEndId}</EndToEndId></Refs><RltdPties><Dbtr><Nm>Nordwerk Software GmbH</Nm></Dbtr><DbtrAcct><Id><IBAN>${KUNDE}</IBAN></Id></DbtrAcct>
      <Cdtr><Nm>Testfirma</Nm></Cdtr><CdtrAcct><Id><IBAN>DE89370400440532013000</IBAN></Id></CdtrAcct></RltdPties><RmtInf><Ustrd>Rechnung ${a.number}</Ustrd></RmtInf>`;
    const importieren = (name: string, eintraege: string) =>
      bank.importStatement(
        actor,
        {
          bytes: new TextEncoder().encode(`<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Id>${name}</Id>
            <Acct><Id><IBAN>DE89370400440532013000</IBAN></Id><Ccy>EUR</Ccy></Acct>${eintraege}</Stmt></BkToCstmrStmt></Document>`),
          filename: `${name}.xml`,
        },
        null,
      );
    await importieren("gutschrift", eintrag("CRDT", "2026-11-16", "297.50", posten));
    expect(await offen(a.id)).toBe(0);
    await importieren("rueckgabe", eintrag("DBIT", "2026-11-20", "300.50", `${posten}<RtrInf><Rsn><Cd>AM04</Cd></Rsn></RtrInf>`));
    expect(await zuordnungen(await umsatzAm("2026-11-20"))).toHaveLength(2);
    expect(await offen(a.id)).toBe(29_750);
  });

  it("nach einem erneuten Einzug zählt die alte Gutschrift nicht als neue", async () => {
    const { a, accountId } = await eingezogen();
    await auszugImportieren([ruecklastschrift(a.number)]);
    expect(await offen(a.id)).toBe(29_750);
    await bank.createDirectDebitFile(actor, { bankAccountId: accountId, invoiceIds: [a.id] }, new Date("2026-11-24T08:00:00Z"));
    // Die zweite Gutschrift ist noch offen, der Kunde überweist nach der zweiten Rückgabe
    await auszugImportieren([
      auszugZeile("27.11.26", "SEPA-Lastschrift", "297,50", true),
      ruecklastschrift(a.number, "-300,50", "01.12.26"),
      auszugZeile("03.12.26", `Rechnung ${a.number}`, "297,50", true).with(7, KUNDE),
    ]);
    expect(await zuordnungen(await umsatzAm("2026-12-03"))).toHaveLength(1);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id, "2026-12-01");
  });

  it("nicht, wenn der Abgang vor dem Einzug gebucht ist", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number, "-300,50", "06.11.26")]);
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id, "2026-11-06");
  });

  it("nicht, wenn ein Dritter abbucht und den Text einer Rücklastschrift samt Referenz schreibt", async () => {
    const { a } = await eingezogen();
    const { endToEndId } = (await bank.collectedDirectDebits()).find((i) => i.invoiceId === a.id)!;
    const zweck = `RUECKLASTSCHRIFT Rechnung ${a.number} ${endToEndId}`;
    await auszugImportieren([auszugZeile("20.11.26", zweck, "-300,50", false).with(4, "Fremder Einzug GmbH").with(7, "DE02100100100006820101")]);
    await bleibtVorschlag(a.id);
  });

  it("nicht, wenn der Kunde überweist und die Referenz als eigene Kennung angibt, solange die Gutschrift offen ist", async () => {
    const { a, accountId } = await lastschriftFirma(sql, "SKR03", "soll");
    const { endToEndId } = (await bank.collectedDirectDebits()).find((i) => i.invoiceId === a.id)!;
    await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
    const camt = `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Id>1</Id><Acct><Id><IBAN>DE89370400440532013000</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Ntry><Amt Ccy="EUR">297.50</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-18</Dt></BookgDt><NtryDtls><TxDtls>
        <Refs><EndToEndId>${endToEndId}</EndToEndId></Refs><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(camt), filename: "ueberweisung.xml" }, null);
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatzAm("2026-11-18"), invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    await auszugImportieren([ruecklastschrift(a.number)]);
    await bleibtVorschlag(a.id);
  });

  it("eine aufgehobene Sammelgutschrift zählt nicht als Einzug", async () => {
    const { a, accountId, ueberwiesen } = await selbstUeberwiesen("297,50", KUNDE);
    const sammler = await umsatzAm("2026-11-16");
    await bank.allocateDirectDebitBatch(actor, sammler);
    await bank.reverseAllocation(actor, (await zuordnungen(sammler))[0]!.id);
    await bank.allocate(actor, { kind: "invoice", transactionId: ueberwiesen, invoiceId: a.id, amount: 29_750 });
    await automatik(accountId, true);
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("nicht am Konto eines Zahlungsdienstleisters", async () => {
    const { a, accountId } = await eingezogen();
    const { id: paypal } = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    await bank.updateAccount(actor, { id: paypal, name: "PayPal", autoAllocationEnabled: true });
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      select ${paypal}, import_id, '2026-11-20', -30050, 'Nordwerk Software GmbH', ${`RUECKLASTSCHRIFT Rechnung ${a.number}`}, 'pp-1'
        from bank_transactions where bank_account_id = ${accountId} limit 1`;
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await offen(a.id)).toBe(0);
  });

  it("nicht auf einem stillgelegten Konto und nicht in fremder Währung", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number)]);
    await automatik(accountId, true);
    await sql`update bank_accounts set closed_on = '2026-11-30' where id = ${accountId}`;
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);

    const zweite = await eingezogen();
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, currency, counterparty_name, purpose, dedup_hash)
      select bank_account_id, import_id, '2026-11-20', -30050, 'USD', 'Nordwerk Software GmbH', ${`RUECKLASTSCHRIFT Rechnung ${zweite.a.number}`}, 'usd-1'
        from bank_transactions limit 1`;
    expect(await bank.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(zweite.a.id);
  });

  it("nicht aus einer externen Quelle der REST-API: das Recht bank:importieren bucht nichts", async () => {
    // Angriff: Ein Token, das nur liefern darf, erfindet eine Rücklastschrift; die bezahlte Rechnung stünde wieder offen
    const { a, accountId } = await eingezogen();
    await bank.addExternalSource(actor, { accountId, provider: "eigene-abo-plattform", externalAccountId: "konto-1", cutoverDate: "2026-11-17" });
    const { importExternalBatch } = await import("./externe-quellen.ts");
    await importExternalBatch("api:test", {
      contractVersion: 1,
      provider: "eigene-abo-plattform",
      externalAccountId: "konto-1",
      idempotencyKey: "angriff-1",
      fetchedAt: "2026-11-21T08:00:00+01:00",
      coverage: { from: "2026-11-17", to: "2026-11-20" },
      part: { fetchId: "angriff-1", index: 0, last: true },
      movements: [
        {
          sourceEventId: "E-1",
          component: "main",
          kind: "payment",
          bookingDate: "2026-11-20",
          amount: -30_050,
          currency: "EUR",
          counterpartyName: "Nordwerk Software GmbH",
          purpose: `RUECKLASTSCHRIFT AM04 Rechnung ${a.number}`,
        },
      ],
    });
    expect(await bank.automatischZuordnen({ einmalMelden: true })).toEqual({ gebucht: 0, fehler: [] });
    await bleibtVorschlag(a.id);
  });

  it("mehrere Läufe zugleich buchen einmal und melden keinen Fehler", async () => {
    const { a, accountId } = await eingezogen({ ein: false });
    await auszugImportieren([ruecklastschrift(a.number)]);
    await automatik(accountId, true);
    const laeufe = await Promise.all([bank.automatischZuordnen(), bank.automatischZuordnen(), bank.automatischZuordnen()]);
    expect(laeufe.reduce((summe, lauf) => summe + lauf.gebucht, 0)).toBe(1);
    expect(laeufe.flatMap((lauf) => lauf.fehler)).toEqual([]);
    expect(await offen(a.id)).toBe(29_750);
  });
});
