import type { StripeClient } from "@haben/import";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Bankkonto stilllegen (#2899): Ein aufgelöstes Geschäftskonto bekommt seinen letzten Tag. Es bleibt mit allen Umsätzen in
 * der Liste der Konten, nimmt nach dem Tag aber keinen Umsatz mehr an. Stilllegen geht erst, wenn kein Umsatz mehr offen ist
 * und der Tag nicht vor dem letzten Umsatz liegt; gelöscht wird nichts, der Schritt steht im Änderungsprotokoll.
 */

describe.skipIf(!testDatabaseUrl)("Bankkonto stilllegen (Postgres, #2899)", () => {
  let bank: typeof import("./index.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let exporter: typeof import("../archiv/export.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    exporter = await import("../archiv/export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate bank_neutralizations, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, psp_connections, journal_lines, journal_entries,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
  });

  /** Konto mit einer zugeordneten Gebühr am 30.09.2026 */
  async function erledigtesKonto() {
    const { accountId } = await bank.importStatement(actor, dkbCsv([["30.09.26", "Sparkasse", "Gebühr", "-5,00"]]), null);
    const [umsatz] = await sql`select id from bank_transactions where bank_account_id = ${accountId}`;
    await bank.allocate(actor, { kind: "gebuehren", transactionId: umsatz!.id, amount: -500 });
    return accountId;
  }

  it("legt ein Konto mit zugeordneten Umsätzen still und nimmt es wieder auf, beides im Änderungsprotokoll", async () => {
    const id = await erledigtesKonto();
    expect(await bank.closeState(id)).toEqual({ blocker: null, lastBookingDate: "2026-09-30" });

    await bank.closeAccount(actor, { id, closedOn: "2026-09-30" });

    // Das Konto bleibt in der Liste der Konten (Filter der Umsatzliste), seine Umsätze bleiben
    expect((await bank.listAccounts()).map((a) => [a.id, a.closedOn, a.transactionCount])).toEqual([[id, "2026-09-30", 1]]);
    expect(await bank.listClosedAccounts()).toMatchObject([{ id, closedOn: "2026-09-30", transactionCount: 1 }]);
    const audit = () =>
      sql`select actor, old_value, new_value from audit_log where table_name = 'bank_accounts' and action = 'UPDATE' order by id desc limit 1`;
    expect((await audit())[0]).toMatchObject({ actor, old_value: { closed_on: null }, new_value: { closed_on: "2026-09-30" } });

    await bank.reopenAccount(actor, id);

    expect((await bank.listAccounts())[0]?.closedOn).toBeNull();
    expect(await bank.listClosedAccounts()).toEqual([]);
    expect((await audit())[0]).toMatchObject({ actor, old_value: { closed_on: "2026-09-30" }, new_value: { closed_on: null } });
  });

  it("lehnt ab, solange ein Umsatz offen ist", async () => {
    const { accountId: id } = await bank.importStatement(actor, dkbCsv([["30.09.26", "Kunde A", "Rechnung", "100,00"]]), null);
    expect((await bank.closeState(id)).blocker).toMatch(/1 Umsatz .* offen/);
    await expect(bank.closeAccount(actor, { id, closedOn: "2026-09-30" })).rejects.toThrow(/offen/);
    expect((await bank.listAccounts())[0]?.closedOn).toBeNull();
  });

  it("lehnt einen Tag vor dem letzten Umsatz ab, auch an der Datenbank vorbei am Server", async () => {
    const id = await erledigtesKonto();
    await expect(bank.closeAccount(actor, { id, closedOn: "2026-09-29" })).rejects.toThrow(/30\.09\.2026/);
    await expect(sql`update bank_accounts set closed_on = '2026-09-29' where id = ${id}`).rejects.toThrow(/Nach dem Tag der Stilllegung/);
  });

  it("lehnt einen Tag in der Zukunft, ein zweites Stilllegen und ein Wiederaufnehmen ohne Stilllegung ab", async () => {
    const id = await erledigtesKonto();
    await expect(bank.closeAccount(actor, { id, closedOn: "2999-01-01" })).rejects.toThrow(/Zukunft/);
    await expect(bank.reopenAccount(actor, id)).rejects.toThrow(/nicht stillgelegt/);
    await bank.closeAccount(actor, { id, closedOn: "2026-10-01" });
    await expect(bank.closeAccount(actor, { id, closedOn: "2026-10-02" })).rejects.toThrow(/schon stillgelegt/);
  });

  it("legt ein ausgeschlossenes Konto nicht still und schließt ein stillgelegtes nicht aus", async () => {
    const [konto] = await sql`insert into bank_accounts (name, iban) values ('Zweite Firma', 'DE89370400440532013000') returning id`;
    const fremdes = konto!.id as string;
    await bank.excludeAccount(actor, fremdes);
    await expect(bank.closeAccount(actor, { id: fremdes, closedOn: "2026-09-30" })).rejects.toThrow(/ausgeschlossen/);
    await bank.includeAccount(actor, fremdes);
    await bank.closeAccount(actor, { id: fremdes, closedOn: "2026-09-30" });
    await expect(bank.excludeAccount(actor, fremdes)).rejects.toThrow(/stillgelegt.*zuerst unter „Stillgelegte Konten“ wieder auf/);
    await expect(sql`update bank_accounts set excluded_at = now() where id = ${fremdes}`).rejects.toThrow(/stillgelegtes nicht ausschließen/);
  });

  it("legt auch das Konto eines Zahlungsdienstleisters still", async () => {
    const { id } = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    await bank.closeAccount(actor, { id, closedOn: "2026-09-30" });
    expect(await bank.listClosedAccounts()).toMatchObject([{ id, closedOn: "2026-09-30" }]);
  });

  it("bindet keine neue Verbindung an das stillgelegte Konto eines Zahlungsdienstleisters, weder automatisch noch gewählt", async () => {
    const psp = await import("../zahlungsdienstleister/index.ts");
    psp.setStripeClientFactory(() => ({ accountId: async () => "acct_neu", balanceTransactions: async () => [] }) as unknown as StripeClient);
    const { id: alt } = await bank.createProviderAccount(actor, { name: "Stripe alt", provider: "stripe" });
    await bank.closeAccount(actor, { id: alt, closedOn: "2026-10-31" });
    const neu = { provider: "stripe", name: "Stripe neu", fetchFrom: "2026-11-01", eingabe: { apiKey: "rk_live_neuaaaaaaaaaaa" } } as const;
    await expect(psp.speichereVerbindung(actor, { ...neu, bankAccountId: alt })).rejects.toThrow(/stillgelegt/);
    const { id } = await psp.speichereVerbindung(actor, { ...neu, bankAccountId: null });
    expect((await psp.abrufen(actor, id, new Date("2026-11-24T10:00:00Z"))).error).toBeNull();
    const gebunden = (await psp.ladeVerbindung(id))!.row.bankAccountId;
    expect(gebunden).not.toBeNull();
    expect(gebunden).not.toBe(alt);
  });

  it("lehnt eine neue Verbindung ab, deren Konto beim Anbieter schon in das stillgelegte Konto schreibt (Quellenbindung)", async () => {
    const psp = await import("../zahlungsdienstleister/index.ts");
    psp.setStripeClientFactory(() => ({ accountId: async () => "acct_alt", balanceTransactions: async () => [] }) as unknown as StripeClient);
    const { id: alt } = await bank.createProviderAccount(actor, { name: "Stripe alt", provider: "stripe" });
    const eingabe = { provider: "stripe", name: "Stripe", fetchFrom: "2026-10-01", eingabe: { apiKey: "rk_live_altaaaaaaaaaaa" } } as const;
    const erste = await psp.speichereVerbindung(actor, { ...eingabe, bankAccountId: alt });
    // Wie nach einem Abruf mit Umsätzen: Die Quelle acct_alt gehört zum Konto (import_sources, #306)
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      await tx`insert into import_sources (bank_account_id, provider, external_account_id, account_kind) values (${alt}, 'stripe', 'acct_alt', 'psp')`;
    });
    await psp.entferneVerbindung(actor, erste.id);
    await bank.closeAccount(actor, { id: alt, closedOn: "2026-10-31" });
    await expect(psp.speichereVerbindung(actor, { ...eingabe, name: "Stripe neu", bankAccountId: null })).rejects.toThrow(/stillgelegte Konto Stripe alt/);
    await bank.reopenAccount(actor, alt);
    const { id } = await psp.speichereVerbindung(actor, { ...eingabe, name: "Stripe neu", bankAccountId: null });
    expect((await psp.ladeVerbindung(id))!.row.bankAccountId).toBe(alt);
  });

  it("lässt den automatischen Abruf eines Zahlungsdienstleisters aus, solange sein Konto stillgelegt ist", async () => {
    const psp = await import("../zahlungsdienstleister/index.ts");
    let abrufe = 0;
    psp.setStripeClientFactory(
      () =>
        ({
          accountId: async () => "acct_shop",
          balanceTransactions: async () => {
            abrufe++;
            return [];
          },
        }) as unknown as StripeClient,
    );
    const { id } = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    const verbindung = await psp.speichereVerbindung(actor, {
      provider: "stripe",
      name: "Stripe",
      bankAccountId: id,
      fetchFrom: "2026-10-01",
      eingabe: { apiKey: "rk_live_gutaaaaaaaaaaa" },
    });
    await bank.closeAccount(actor, { id, closedOn: "2026-10-31" });
    const jetzt = new Date("2026-11-24T10:00:00Z");
    expect(await psp.runDuePspSyncs(jetzt)).toMatchObject({ synced: 0, errors: [] });
    expect(abrufe).toBe(0);
    // „Jetzt abrufen“ und „Alle abrufen“ fragen den Anbieter ebenso wenig und merken sich keinen Anlauf
    const vonHand = await psp.abrufen(actor, verbindung.id, jetzt);
    expect(vonHand).toMatchObject({ entries: 0, added: 0, accountName: "Stripe", error: null });
    expect(vonHand.messages.join(" ")).toMatch(/seit dem 31\.10\.2026 stillgelegt/);
    expect(abrufe).toBe(0);
    expect((await psp.ladeVerbindung(verbindung.id))!.row).toMatchObject({ lastSyncAt: null, lastError: null, fetchFrom: "2026-10-01" });
    // Die Verbindung bleibt mit ihrem stillgelegten Konto bearbeitbar
    const geaendert = { id: verbindung.id, provider: "stripe", name: "Stripe Shop", bankAccountId: id, fetchFrom: "2026-10-01", eingabe: {} };
    await expect(psp.speichereVerbindung(actor, geaendert)).resolves.toMatchObject({ id: verbindung.id });
    await bank.reopenAccount(actor, id);
    expect(await psp.runDuePspSyncs(jetzt)).toMatchObject({ synced: 1, errors: [] });
    expect(abrufe).toBe(1);
  });

  // SKR03 und SKR04, Ist und Soll je einmal, nicht jede Kombination gegen Postgres
  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`lässt Journal, EÜR, Voranmeldung und Jahresarchiv unverändert (${kontenrahmen}, ${versteuerung})`, async () => {
      await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
      const id = await erledigtesKonto();
      const stand = async () => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of exporter.exportYear(2026, new Date("2026-12-01T10:00:00Z"))) chunks.push(chunk);
        // Ohne das Änderungsprotokoll, in dem der Schritt stehen soll, und ohne die Dateien, die dessen Prüfwert oder Hash nennen
        const archiv = Object.fromEntries(
          Object.entries(unzipSync(Buffer.concat(chunks)))
            .map(([pfad, bytes]) => [pfad, new TextDecoder().decode(bytes)] as const)
            .filter(([pfad, text]) => !pfad.startsWith("protokoll/") && pfad !== "verfahrensdokumentation.md" && !text.includes("protokoll/audit.csv")),
        );
        return {
          journal:
            await sql`select to_jsonb(e)::text as buchung, to_jsonb(l)::text as zeile from journal_lines l join journal_entries e on e.id = l.entry_id order by 1, 2`,
          euer: await reports.euerForYear(2026),
          voranmeldung: await figures.computeVatFigures({ year: 2026, month: 9 }),
          jahre: await reports.reportYears(),
          archiv,
        };
      };
      const vorher = await stand();
      expect(vorher.journal.length).toBeGreaterThan(0);
      expect(Object.keys(vorher.archiv).some((pfad) => pfad.startsWith("bank/") && pfad.endsWith("umsaetze.csv"))).toBe(true);

      await bank.closeAccount(actor, { id, closedOn: "2026-09-30" });

      expect(await stand()).toEqual(vorher);
    }, 60_000);
  }

  it("nimmt eine Datei bis zum Tag noch an und lässt spätere Umsätze mit Hinweis aus", async () => {
    const id = await erledigtesKonto();
    await bank.closeAccount(actor, { id, closedOn: "2026-10-02" });
    const zeile = (tag: string, cent: string): [string, string, string, string] => [tag, "Bank", "Abschluss", cent];

    const letzter = await bank.importStatement(actor, dkbCsv([zeile("02.10.26", "-1,00"), zeile("05.10.26", "-2,00"), zeile("06.10.26", "-3,00")]), null);
    expect(letzter).toMatchObject({ added: 1, stilllegungAusgelassen: { anzahl: 2, von: "2026-10-05", bis: "2026-10-06", closedOn: "2026-10-02" } });
    const nurSpaeter = await bank.importStatement(actor, dkbCsv([zeile("07.10.26", "-4,00")]), null);
    expect(nurSpaeter).toMatchObject({ added: 0, stilllegungAusgelassen: { anzahl: 1 } });
    const tage = await sql`select booking_date::text as tag from bank_transactions where bank_account_id = ${id} order by 1`;
    expect(tage.map((t) => t.tag)).toEqual(["2026-09-30", "2026-10-02"]);

    // Ohne Kürzung trägt das Ergebnis den Hinweis nicht
    await bank.reopenAccount(actor, id);
    expect(await bank.importStatement(actor, dkbCsv([zeile("07.10.26", "-4,00")]), null)).not.toHaveProperty("stilllegungAusgelassen");
  });

  it("nimmt nach dem Tag keinen Umsatz mehr an, bis zum Tag schon (Trigger)", async () => {
    const id = await erledigtesKonto();
    await bank.closeAccount(actor, { id, closedOn: "2026-10-02" });
    const neu = (tag: string) => sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, dedup_hash)
      select bank_account_id, import_id, ${tag}, 100, ${`test:${tag}`} from bank_transactions where bank_account_id = ${id} limit 1`;
    await neu("2026-10-02");
    await expect(neu("2026-10-03")).rejects.toThrow(/seit dem 02\.10\.2026 stillgelegt/);
  });

  it("legt kein Konto an, das stillgelegt und ausgeschlossen zugleich ist (Trigger)", async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'test', true)`;
        await tx`insert into bank_accounts (name, iban, closed_on, excluded_at) values ('Beides', 'DE12500105170648489890', '2026-01-01', now())`;
      }),
    ).rejects.toThrow(/stillgelegtes nicht ausschließen/);
  });
});
