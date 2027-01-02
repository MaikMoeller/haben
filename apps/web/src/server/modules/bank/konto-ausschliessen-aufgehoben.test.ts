import { randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Konto mit aufgehobenen Buchungen ausschließen (#580): Wer durch einen fehlerhaften Import Konten angelegt und die
 * Zuordnungen wieder aufgehoben hat, wird die Konten los. Gesperrt bleibt ein Konto, solange eine Zuordnung, Verrechnung
 * oder Ausbuchung wirksam ist (ohne Gegenzeile, gleich wie die Summe aussieht), auch an der Datenbank vorbei am Server.
 * Das Jahresarchiv behält ein Konto mit aufgehobenen Buchungen, und keine Auswertung ändert sich durch den Ausschluss.
 */

const EIGENES = "DE12120300001234567890";
const FREMDES = "DE89370400440532013000";
const OHNE_BUCHUNG = "DE02120300000000202051";

describe.skipIf(!testDatabaseUrl)("Konto mit aufgehobenen Buchungen ausschließen (Postgres, #580)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/index.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let exporter: typeof import("../archiv/export.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/index.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    auswertungen = await import("../auswertungen/index.ts");
    exporter = await import("../archiv/export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate legacy_bank_transactions, lexoffice_imports, bank_neutralizations, write_offs, allocations, bank_transactions,
      bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions,
      contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '+49 421 1', '60/145/12345',
        'DE123456789', 'HB', ${EIGENES}, 'SKR03', 'ist')`;
  });

  type Zeile = [string, string, string, string];

  async function konto(iban: string, rows: Zeile[]) {
    return (await bank.importStatement(actor, dkbCsv(rows, iban), null)).accountId;
  }

  const umsatz = async (cents: number, accountId: string) => {
    const [row] = await sql`select id from bank_transactions where amount = ${cents} and bank_account_id = ${accountId}`;
    return row!.id as string;
  };

  const zuordnungVon = async (transactionId: string) => {
    const [row] = await sql`select id from allocations a where transaction_id = ${transactionId} and reverses_id is null
      and not exists (select 1 from allocations r where r.reverses_id = a.id)`;
    return row!.id as string;
  };

  async function gebuehr(transactionId: string, cents: number, reassignsId?: string) {
    await bank.allocate(actor, { kind: "gebuehren", transactionId, amount: cents, reassignsId });
    return zuordnungVon(transactionId);
  }

  /** Festgeschriebene Rechnung über 1.190,00 € brutto */
  async function rechnung() {
    const contact = await contacts.createContact(actor, {
      kundennummer: "",
      name: `Kunde ${randomUUID().slice(0, 8)}`,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@example.org",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const draft = await invoices.createDraft(actor, {
      ...(await invoices.newDraftDefaults("2025-12-01")),
      contactId: contact.id,
      format: "zugferd",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Direkt an der Datenbank, wie jemand, der am Server vorbei schreibt */
  const sperrenInDerDatenbank = (accountId: string) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`update bank_accounts set excluded_at = now() where id = ${accountId}`;
    });

  const aufgenommen = (accountId: string) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`update bank_accounts set excluded_at = null where id = ${accountId}`;
    });

  /** Je Art zwei wirksame Buchungen; `aufheben` hebt die erste bzw. zweite wieder auf */
  const ARTEN = {
    Zuordnung: {
      datum: /09\.10\.2026/,
      meldung: /noch zugeordnet|schon zugeordnet/,
      anlegen: async () => {
        const accountId = await konto(FREMDES, [
          ["02.10.26", "Sparkasse", "Gebühr", "-5,00"],
          ["09.10.26", "Sparkasse", "Gebühr", "-6,00"],
        ]);
        const zeilen = [await gebuehr(await umsatz(-500, accountId), -500), await gebuehr(await umsatz(-600, accountId), -600)];
        return { accountId, aufheben: (i: number) => bank.reverseAllocation(actor, zeilen[i]!) };
      },
    },
    Verrechnung: {
      datum: /1[67]\.10\.2026/,
      meldung: /verrechnet/,
      anlegen: async () => {
        const accountId = await konto(FREMDES, [
          ["14.10.26", "PAYPAL *EBAY DE", "Kartenpruefung", "-1,00"],
          ["15.10.26", "PAYPAL *EBAY DE", "Rueckbuchung", "1,00"],
          ["16.10.26", "PAYPAL *EBAY DE", "Kartenpruefung", "-2,00"],
          ["17.10.26", "PAYPAL *EBAY DE", "Rueckbuchung", "2,00"],
        ]);
        for (const cent of [100, 200]) {
          await bank.neutralizeTransactions(actor, {
            transactionId: await umsatz(-cent, accountId),
            counterTransactionId: await umsatz(cent, accountId),
            note: "Kartenprüfung",
          });
        }
        const zeilen = await sql`select id from bank_neutralizations order by created_at, id`;
        return { accountId, aufheben: (i: number) => bank.reverseNeutralization(actor, zeilen[i]!.id) };
      },
    },
    "Zahlung mit Ausbuchung": {
      datum: /03\.10\.2026/,
      meldung: /noch zugeordnet|schon zugeordnet/,
      anlegen: async () => {
        const rechnungen = [await rechnung(), await rechnung()];
        const accountId = await konto(FREMDES, [
          ["02.10.26", "Kunde A", "Rechnung 1", "1166,20"],
          ["03.10.26", "Kunde B", "Rechnung 2", "1160,00"],
        ]);
        const zeilen: string[] = [];
        for (const [i, cent] of [116_620, 116_000].entries()) {
          const transactionId = await umsatz(cent, accountId);
          await bank.allocateWithRest(actor, { transactionId, target: { kind: "invoice", invoiceId: rechnungen[i]!.id }, rest: "skonto" });
          zeilen.push(await zuordnungVon(transactionId));
        }
        return { accountId, aufheben: (i: number) => bank.reverseAllocation(actor, zeilen[i]!) };
      },
    },
  };

  for (const [art, { datum, meldung, anlegen }] of Object.entries(ARTEN)) {
    it(`${art}: gesperrt, solange eine wirksam ist; sind alle aufgehoben, geht der Ausschluss, auch an der Datenbank`, async () => {
      const { accountId, aufheben } = await anlegen();
      await aufheben(0);
      await expect(bank.excludeAccount(actor, accountId)).rejects.toThrow(meldung);
      const grund = await bank.excludeBlocker(accountId);
      expect(grund).toMatch(datum);
      expect(grund).toContain("Hebe zuerst alle noch wirksamen Zuordnungen, Verrechnungen und Ausbuchungen auf");
      await expect(sperrenInDerDatenbank(accountId)).rejects.toThrow(meldung);

      await aufheben(1);
      expect(await bank.excludeBlocker(accountId)).toBeNull();
      await sperrenInDerDatenbank(accountId);
      await aufgenommen(accountId);
      await bank.excludeAccount(actor, accountId);
      expect((await bank.listExcludedAccounts()).map((a) => a.id)).toEqual([accountId]);
    }, 30_000);
  }

  it("sperrt eine wirksame Ausbuchung auch ohne wirksame Zuordnung, auch an der Datenbank", async () => {
    const invoice = await rechnung();
    const accountId = await konto(FREMDES, [["02.10.26", "Kunde A", "Rechnung 1", "1166,20"]]);
    const transactionId = await umsatz(116_620, accountId);
    // Über den Server entsteht sie nur mit ihrer Zahlung; die Regel der Datenbank prüft die Ausbuchungen trotzdem für sich
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`insert into write_offs (kind, invoice_id, transaction_id, date, amount)
        values ('skonto', ${invoice.id}, ${transactionId}, '2026-10-02', 2380)`;
    });
    await expect(bank.excludeAccount(actor, accountId)).rejects.toThrow(/Ausbuchung/);
    await expect(sperrenInDerDatenbank(accountId)).rejects.toThrow(/Ausbuchung/);
  });

  it("sperrt wieder, wenn eine aufgehobene Zuordnung neu vergeben ist", async () => {
    const accountId = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    const id = await umsatz(-500, accountId);
    const erste = await gebuehr(id, -500);
    await bank.reverseAllocation(actor, erste);
    const zweite = await gebuehr(id, -500, erste);
    await expect(bank.excludeAccount(actor, accountId)).rejects.toThrow(/zugeordnet/);
    await expect(sperrenInDerDatenbank(accountId)).rejects.toThrow(/zugeordnet/);
    await bank.reverseAllocation(actor, zweite);
    await bank.excludeAccount(actor, accountId);
  });

  it("sperrt eine Aufteilung, die sich zu 0 summiert: Es zählt die Gegenzeile, nicht die Summe", async () => {
    const accountId = await konto(FREMDES, [["02.10.26", "Sparkasse", "Abschluss", "-5,00"]]);
    const id = await umsatz(-500, accountId);
    const splitId = randomUUID();
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      for (const cent of [-500, 500]) {
        await tx`insert into allocations (transaction_id, kind, amount, split_id) values (${id}, 'gebuehren', ${cent}, ${splitId})`;
      }
    });
    await expect(bank.excludeAccount(actor, accountId)).rejects.toThrow(/zugeordnet/);
    await expect(sperrenInDerDatenbank(accountId)).rejects.toThrow(/zugeordnet/);
  });

  it("rät nach einem Storno nicht zum Aufheben, denn seine Verrechnung bleibt für immer (#1867)", async () => {
    const accountId = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    const eintrag = { id: randomUUID(), bankAccountId: accountId, bookingDate: "2026-11-02", amount: -300, counterpartyName: "Buchladen" };
    const { transactionId } = await bank.umsatzEintragen(actor, eintrag);
    await bank.umsatzStornieren(actor, transactionId);
    const meldung = await bank.excludeBlocker(accountId);
    expect(meldung).toMatch(/02\.11\.2026.*-3,00\s€.*Buchladen.*storniert/);
    expect(meldung).toContain("Ein Storno lässt sich nicht aufheben");
    expect(meldung).not.toContain("Hebe zuerst");
    await expect(bank.excludeAccount(actor, accountId)).rejects.toThrow(meldung!);
    await expect(sperrenInDerDatenbank(accountId)).rejects.toThrow(/verrechnet/);

    // Auch mit einer anderen wirksamen Zuordnung muss die Meldung den stornierten Umsatz nennen (#4468).
    await gebuehr(await umsatz(-500, accountId), -500);
    expect(await bank.excludeBlocker(accountId)).toBe(meldung);
  });

  it("wartet an der Datenbank auf eine laufende Zuordnung nach einer Aufhebung und lehnt dann ab", async () => {
    const accountId = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    const id = await umsatz(-500, accountId);
    await bank.reverseAllocation(actor, await gebuehr(id, -500));
    let ausschluss!: Promise<unknown>;
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`insert into allocations (transaction_id, kind, amount) values (${id}, 'gebuehren', -500)`;
      ausschluss = bank.excludeAccount(actor, accountId).then(
        () => "ausgeschlossen",
        (e: Error) => e.message,
      );
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(await ausschluss).toMatch(/Inzwischen.*02\.10\.2026.*-5,00\s€.*Sparkasse.*noch zugeordnet/);
    const [a] = await sql`select excluded_at from bank_accounts where id = ${accountId}`;
    expect(a?.excluded_at).toBeNull();
  });

  it("Ausschluss und gleichzeitige Zuordnung nach einer Aufhebung: nie ausgeschlossen und wirksam zugeordnet zugleich", async () => {
    for (let i = 0; i < 6; i++) {
      await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries cascade`;
      const accountId = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
      const id = await umsatz(-500, accountId);
      await bank.reverseAllocation(actor, await gebuehr(id, -500));
      const [ausschluss, zuordnung] = await Promise.allSettled([
        bank.excludeAccount(actor, accountId),
        bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -500 }),
      ]);
      expect([ausschluss.status, zuordnung.status].filter((s) => s === "fulfilled").length, `Durchlauf ${i}`).toBeLessThanOrEqual(1);
      const [a] = await sql`select excluded_at from bank_accounts where id = ${accountId}`;
      const [z] = await sql`select count(*)::int as n from allocations z where reverses_id is null
        and not exists (select 1 from allocations r where r.reverses_id = z.id)`;
      expect(a?.excluded_at !== null && (z?.n ?? 0) > 0, `Durchlauf ${i}: ausgeschlossen und zugeordnet`).toBe(false);
    }
  }, 30_000);

  async function archiv(year: number) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of exporter.exportYear(year, new Date("2026-12-20T10:00:00Z"))) chunks.push(chunk);
    return Object.fromEntries(Object.entries(unzipSync(Buffer.concat(chunks))).map(([pfad, bytes]) => [pfad, new TextDecoder().decode(bytes)] as const));
  }

  /** Ein Umsatz aus der bisherigen Buchhaltung für dasselbe Konto an einem Tag, den Haben selbst führt */
  async function altumsatz(iban: string, externalId: string, tag: string) {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      const [imp] = await tx`insert into lexoffice_imports (source, status, progress) values ('sevdesk', 'fertig', '{}') returning id`;
      await tx`insert into legacy_bank_transactions (import_id, source, external_id, account_id, account_kind, account_iban, currency, date, amount, status, raw)
        values (${imp!.id}, 'sevdesk', ${externalId}, ${iban}, 'bank', ${iban}, 'EUR', ${tag}, -500, '400', '{}')`;
    });
  }

  it("behält ein Konto mit aufgehobenen Buchungen im Jahresarchiv; ein fremdes ohne Buchung fehlt, bis es wieder aufgenommen ist", async () => {
    const gebucht = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    await bank.reverseAllocation(actor, await gebuehr(await umsatz(-500, gebucht), -500));
    const leer = await konto(OHNE_BUCHUNG, [["03.10.26", "Kunde B", "Rechnung", "200,00"]]);
    // Nur eine aufgehobene Verrechnung, in einem Jahr ohne jede Buchung
    const verrechnet = await konto("DE02500105170137075030", [
      ["14.03.24", "Bank", "Probe", "-1,00"],
      ["15.03.24", "Bank", "Probe zurück", "1,00"],
    ]);
    await bank.neutralizeTransactions(actor, {
      transactionId: await umsatz(-100, verrechnet),
      counterTransactionId: await umsatz(100, verrechnet),
      note: "Probe",
    });
    const [verrechnung] = await sql`select id from bank_neutralizations`;
    await bank.reverseNeutralization(actor, verrechnung!.id);
    await altumsatz(FREMDES, "alt-gebucht", "2026-10-02");
    await altumsatz(OHNE_BUCHUNG, "alt-leer", "2026-10-03");

    for (const id of [gebucht, leer, verrechnet]) await bank.excludeAccount(actor, id);

    const dateien = await archiv(2026);
    expect(dateien[`bank/${FREMDES}/umsaetze.csv`]).toContain("Gebühr");
    expect(dateien["bank/importe.csv"]).toContain(FREMDES);
    expect(dateien["bank/zuordnungen.csv"]).toContain(FREMDES);
    expect(dateien["stammdaten/bankkonten.csv"]).toContain(FREMDES);
    expect(Object.entries(dateien).filter(([pfad, text]) => pfad.startsWith("bank/") && `${pfad}${text}`.includes(OHNE_BUCHUNG))).toEqual([]);
    expect(dateien["stammdaten/bankkonten.csv"]).not.toContain(OHNE_BUCHUNG);
    // Was unter bank/ steht, kommt nicht ein zweites Mal aus der bisherigen Buchhaltung; was dort fehlt, schon
    expect(dateien["lexoffice/bankumsaetze.csv"]).not.toContain("alt-gebucht");
    expect(dateien["lexoffice/bankumsaetze.csv"]).toContain("alt-leer");

    expect(await exporter.exportYears(new Date("2026-12-20T10:00:00Z"))).toContain(2024);
    expect((await archiv(2024))["bank/verrechnungen.csv"]).toContain("Probe");

    await bank.includeAccount(actor, leer);
    const wieder = await archiv(2026);
    expect(wieder[`bank/${OHNE_BUCHUNG}/umsaetze.csv`]).toContain("Rechnung");
    expect(wieder["bank/importe.csv"]).toContain(OHNE_BUCHUNG);
    expect(wieder["stammdaten/bankkonten.csv"]).toContain(OHNE_BUCHUNG);
    expect(wieder["lexoffice/bankumsaetze.csv"] ?? "").not.toContain("alt-leer");
  }, 60_000);

  // SKR03 und SKR04, Ist und Soll je einmal, nicht jede Kombination gegen Postgres
  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`lässt Journal, EÜR, Voranmeldung, Gesamtumsatz und Archiv unverändert, auch über Monat und Jahr (${kontenrahmen}, ${versteuerung})`, async () => {
      await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
      const eigenes = await konto(EIGENES, [["05.10.26", "Sparkasse", "Gebühr", "-7,00"]]);
      await gebuehr(await umsatz(-700, eigenes), -700);

      const invoice = await rechnung();
      const fremdes = await konto(FREMDES, [
        ["15.12.25", "Kunde", "Rechnung", "1190,00"],
        ["16.12.25", "Kartenbank", "Cashback", "0,25"],
        ["30.09.26", "Sparkasse", "Gebühr", "-5,00"],
      ]);
      await bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(119_000, fremdes), invoiceId: invoice.id, amount: 119_000 });
      await bank.reverseAllocation(actor, await zuordnungVon(await umsatz(119_000, fremdes)), "2026-01-10");
      const cashback = await umsatz(25, fremdes);
      await bank.allocate(actor, { kind: "kategorie", transactionId: cashback, amount: 25, kategorie: { kategorie: "kartenCashback", steuersatz: 0 } });
      await bank.reverseAllocation(actor, await zuordnungVon(cashback), "2026-01-12");
      await bank.reverseAllocation(actor, await gebuehr(await umsatz(-500, fremdes), -500), "2026-10-05");
      // Ein Umsatz von Hand, zugeordnet und wieder aufgehoben, steht auch in bank/von-hand.csv
      const { transactionId: vonHand } = await bank.umsatzEintragen(actor, {
        id: randomUUID(),
        bankAccountId: fremdes,
        bookingDate: "2026-11-02",
        amount: -300,
        counterpartyName: "Sparkasse",
      });
      await bank.reverseAllocation(actor, await gebuehr(vonHand, -300), "2026-11-03");
      await altumsatz(FREMDES, "alt-gebucht", "2026-09-30");

      const stand = async () => {
        const gesamtumsatz = [];
        for (const year of [2025, 2026]) {
          const { included, items } = await auswertungen.gesamtumsatzForYear(year);
          // Ein offener Betrag auf dem fremden Konto ist kein Umsatz dieser Firma; er fällt mit dem Ausschluss weg (#462)
          const gebucht = items.filter((item) => !item.sourceId.startsWith("open:")).sort((a, b) => a.sourceId.localeCompare(b.sourceId));
          gesamtumsatz.push({ included, gebucht });
        }
        const archive = [];
        for (const year of [2025, 2026]) {
          // Ohne das Änderungsprotokoll, in dem der Schritt stehen soll, und ohne die Dateien, die dessen Prüfwert oder Hash nennen
          archive.push(
            Object.entries(await archiv(year)).filter(
              ([pfad, text]) => !pfad.startsWith("protokoll/") && pfad !== "verfahrensdokumentation.md" && !text.includes("protokoll/audit.csv"),
            ),
          );
        }
        const voranmeldung = [];
        for (const [year, month] of [
          [2025, 12],
          [2026, 1],
          [2026, 9],
          [2026, 10],
          [2026, 11],
        ] as const) {
          voranmeldung.push(await figures.computeVatFigures({ year, month }));
        }
        return {
          journal:
            await sql`select to_jsonb(e)::text as buchung, to_jsonb(l)::text as zeile from journal_lines l join journal_entries e on e.id = l.entry_id order by 1, 2`,
          euer: [await reports.euerForYear(2025), await reports.euerForYear(2026)],
          voranmeldung,
          gesamtumsatz,
          jahre: await reports.reportYears(),
          archive,
        };
      };
      const vorher = await stand();
      expect(vorher.journal.length).toBeGreaterThan(0);
      // Die nicht steuerbare Einnahme zählt 2025 und mindert sich 2026
      expect(vorher.gesamtumsatz.map((g) => g.gebucht.filter((i) => i.nonTaxableIncome).map((i) => i.net))).toEqual([[25], [-25]]);

      await bank.excludeAccount(actor, fremdes);

      expect(await stand()).toEqual(vorher);
    }, 90_000);
  }
});
