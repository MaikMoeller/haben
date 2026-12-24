import { buildEInvoice } from "@haben/dokumente";
import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * KOST1 und KOST2 an Rechnungen aus dem Fremdsystem (#3806). Beispiel (erfunden): Betriebe Beratung (erster Betrieb) und
 * Photovoltaik, eine Rechnung der Photovoltaik über 1.000,00 € zu 19 % und 100,00 € zu 7 %, brutto 1.297,00 €. Erwartet ist
 * von Hand gerechnet: EÜR 1.100,00 € Entgelt und 197,00 € Umsatzsteuer, alles bei der Photovoltaik, nichts bei der Beratung.
 */
describe.skipIf(!testDatabaseUrl)("Kostenstellen an Rechnungen aus dem Fremdsystem (Postgres, #3806)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let kst: typeof import("../kostenstellen/index.ts");
  let reports: typeof import("../auswertungen/index.ts");
  const actor = "test:fremdrechnung-kost";
  const bezug = { number: "SHOP-1042", issueDate: "2026-10-02" };
  const position = (description: string, unitPrice: number, taxRate: 1900 | 700) => ({
    description,
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice,
    taxRate,
  });
  const zeilen = [position("Wartung", 100_000, 1900), position("Fachbuch", 10_000, 700)];
  let rechnungPdf: Uint8Array;
  let stornoPdf: Uint8Array;
  let korrekturPdf: Uint8Array;
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    bank = await import("../bank/index.ts");
    kst = await import("../kostenstellen/index.ts");
    reports = await import("../auswertungen/index.ts");
    const daten = { issueDate: "2026-10-02", serviceFrom: "2026-10-01", serviceTo: "2026-10-01" };
    rechnungPdf = (await buildEInvoice({ ...sampleDocument({ number: "SHOP-1042", lines: zeilen }), ...daten })).pdf;
    stornoPdf = (await buildEInvoice({ ...sampleDocument({ kind: "storno", number: "SHOP-S-1", lines: zeilen }), ...daten, corrects: bezug })).pdf;
    const teil = [position("Wartung", 10_000, 1900)];
    korrekturPdf = (await buildEInvoice({ ...sampleDocument({ kind: "korrektur", number: "SHOP-G-1", lines: teil }), ...daten, corrects: bezug })).pdf;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, invoice_settlements, invoices, invoice_number_counters, contacts, journal_entries, write_offs,
      allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, cost_centers, betriebe cascade`;
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", { gmbh = false, sphaeren = false } = {}) {
    await sql`insert into company (id, name, rechtsform, sphaeren, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen,
                                   versteuerung, datev_berater_nr, datev_mandant_nr)
      values (1, 'Erika Mustermann', ${gmbh ? "gmbh" : "einzelunternehmen"}, ${sphaeren}, 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example',
              '+49 30 1234567', '13/345/67890', 'DE123456789', 'BE', 'DE89370400440532013000', ${kontenrahmen}, ${versteuerung}, '1001', '1')`;
    const { createContact } = await import("../stammdaten/index.ts");
    const kunde = { kundennummer: "", name: "Musterkunde GmbH", strasse: "Marktplatz 3", plz: "93047", ort: "Regensburg", land: "DE", email: "k@example.com" };
    contactId = (await createContact(actor, { ...kunde, ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
  }

  /** Betriebe Beratung (erster) und Photovoltaik mit KOST1 PV_1, dazu KOST2 PROJEKT */
  async function betriebe() {
    await kst.setBetriebe(actor, true);
    const beratung = (await kst.listBetriebe())[0]!.id;
    const pv = await kst.createBetrieb(actor, { name: "Photovoltaik", einkunftsart: "gewerbe" });
    const kost1Id = await kst.createCostCenter(actor, { dimension: "kost1", code: "PV_1", name: "Photovoltaik", betriebId: pv });
    const kost2Id = await kst.createCostCenter(actor, { dimension: "kost2", code: "PROJEKT", name: "Projekt" });
    return { beratung, pv, kost1Id, kost2Id };
  }

  const datei = (bytes: Uint8Array) => ({ bytes, filename: "original.pdf", mimeType: "application/pdf" });
  async function uebernehmen(over: Record<string, unknown> = {}) {
    const vorschlag = await invoices.foreignInvoiceProposal(datei(rechnungPdf));
    return invoices.adoptForeignInvoiceFile(actor, { ...vorschlag, contactId, ...over }, datei(rechnungPdf), kleinunternehmerStand);
  }
  async function stornieren() {
    const { cancels, number, issueDate } = await invoices.foreignInvoiceProposal(datei(stornoPdf));
    return invoices.adoptForeignCancellationFile(actor, { invoiceId: cancels!.invoiceId, number, issueDate }, datei(stornoPdf));
  }
  async function korrigieren() {
    const { korrigiert, number, issueDate } = await invoices.foreignInvoiceProposal(datei(korrekturPdf));
    return invoices.adoptForeignCorrectionFile(actor, { invoiceId: korrigiert!.invoiceId, number, issueDate }, datei(korrekturPdf));
  }
  const zahlen = (invoiceId: string, amount: number, date = "2026-10-20") => bank.createCashInvoiceEntry(actor, { invoiceId, date, amount }, "2026-12-01");

  /** Rückzahlung vom Geschäftskonto, im Bankabgleich zugeordnet (wie in fremdkorrektur-rueckgewaehr.test.ts) */
  async function erstatten(invoiceId: string, datum: string, betrag: number) {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'konto.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [zeile] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${imp!.id}, ${datum}, ${betrag}, 'Musterkunde GmbH', 'erstattung') returning id`;
    await bank.allocate(actor, { kind: "invoice", transactionId: zeile!.id as string, invoiceId, amount: betrag });
  }

  /** Einnahmen der EÜR und Zahllast im Oktober je Betrieb */
  async function stand({ beratung, pv }: { beratung: string; pv: string }) {
    const { je } = (await reports.euerJeBetrieb(2026))!;
    const { gruppen } = (await reports.betriebeUmsatzsteuer({ year: 2026, month: 10 }))!;
    const wert = (id: string) => ({ gewinn: je.get(id)!.euer.gewinn, zahllast: gruppen.find((g) => g.gruppe === id)!.zahllast });
    expect(gruppen.find((g) => g.name === "Ohne KOST1")!.zahllast).toBe(0);
    return { beratung: wert(beratung), pv: wert(pv) };
  }
  const LEER = { gewinn: 0, zahllast: 0 };

  /** Alle Buchungszeilen ohne die Nummern der Belege, zum Vergleich zweier Läufe */
  const journal = async () =>
    (
      await sql<
        { zeile: string }[]
      >`select concat_ws(' ', e.date, e.source_type, l.account, l.debit, l.credit, l.tax_code, l.basis, 'K1:' || l.kost1, 'K2:' || l.kost2) as zeile
        from journal_lines l join journal_entries e on e.id = l.entry_id order by 1`
    ).map(({ zeile }) => zeile);
  const saldoJeKost = () => sql`select account, kost1, kost2, sum(debit - credit)::int as saldo from journal_lines
    group by account, kost1, kost2 having sum(debit - credit) <> 0`;

  it.each([
    ["SKR03", "ist", "rechnung"],
    ["SKR04", "soll", "gutschrift"],
  ] as const)("%s, %s: eine %s der Photovoltaik steht in EÜR und Umsatzsteuer bei der Photovoltaik", async (kontenrahmen, versteuerung, art) => {
    await firma(kontenrahmen, versteuerung);
    const b = await betriebe();
    const { id } = await uebernehmen({ art, kost1Id: b.kost1Id });
    // Ist: Die Steuer entsteht erst mit der Zahlung (§ 13 Abs. 1 Nr. 1 Buchst. b, § 20 UStG)
    expect(await stand(b)).toEqual({ beratung: LEER, pv: { gewinn: 0, zahllast: versteuerung === "soll" ? 19_700 : 0 } });
    await zahlen(id, 129_700);
    expect(await stand(b)).toEqual({ beratung: LEER, pv: { gewinn: 129_700, zahllast: 19_700 } });
  });

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s, %s: das Storno hebt alles auf, auch mit inzwischen archivierten Kostenstellen", async (kontenrahmen, versteuerung) => {
    await firma(kontenrahmen, versteuerung);
    const b = await betriebe();
    await uebernehmen({ kost1Id: b.kost1Id, kost2Id: b.kost2Id });
    await kst.setCostCenterArchived(actor, b.kost1Id, true);
    await kst.setCostCenterArchived(actor, b.kost2Id, true);
    const { id } = await stornieren();
    expect(await sql`select distinct kost1_id, kost2_id from invoice_lines where invoice_id = ${id}`).toEqual([{ kost1_id: b.kost1Id, kost2_id: b.kost2Id }]);
    expect(await saldoJeKost()).toHaveLength(0);
    expect(await stand(b)).toEqual({ beratung: LEER, pv: LEER });
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: Korrektur einer bezahlten Rechnung und ihre Erstattung mindern die Photovoltaik", async (kontenrahmen, versteuerung) => {
    await firma(kontenrahmen, versteuerung);
    const b = await betriebe();
    const { id } = await uebernehmen({ kost1Id: b.kost1Id });
    await zahlen(id, 129_700);
    await kst.setCostCenterArchived(actor, b.kost1Id, true);
    // Korrektur über 100,00 € zu 19 %; die Steuer mindert sich erst mit der Rückzahlung (#853)
    const korrektur = await korrigieren();
    expect(await stand(b)).toEqual({ beratung: LEER, pv: { gewinn: 129_700, zahllast: 19_700 } });
    await erstatten(korrektur.id, "2026-10-25", -11_900);
    expect(await stand(b)).toEqual({ beratung: LEER, pv: { gewinn: 117_800, zahllast: 17_800 } });
  });

  it("die Korrektur erbt auch KOST2 der Rechnung, inzwischen archiviert", async () => {
    await firma("SKR04", "soll");
    const b = await betriebe();
    await uebernehmen({ kost1Id: b.kost1Id, kost2Id: b.kost2Id });
    await kst.setCostCenterArchived(actor, b.kost2Id, true);
    const { id } = await korrigieren();
    expect(await sql`select kost1_id, kost2_id from invoice_lines where invoice_id = ${id}`).toEqual([{ kost1_id: b.kost1Id, kost2_id: b.kost2Id }]);
    // Erlös 19 % (SKR04 4400): 1.000,00 € der Rechnung abzüglich 100,00 € der Korrektur, alles beim Projekt
    expect((await saldoJeKost()).filter((zeile) => zeile.account === "4400")).toEqual([{ account: "4400", kost1: "PV_1", kost2: "PROJEKT", saldo: -90_000 }]);
  });

  /*
   * Reihenfolge der Sperren (#1978): Wer eine Kostenstelle ändert, hält ihre Zeile und wartet dann auf die Hash-Kette. Die Übernahme
   * sperrt sie deshalb, bevor sie selbst ins Audit-Log schreibt, sonst bräche eine Seite ab (wie in api/belege-kostenstelle.test.ts).
   */
  describe("während jemand die Kostenstelle ändert", () => {
    /** Wie renameCostCenter und setCostCenterArchived: erst die Zeile sperren, dann ändern; dazwischen wartet `aktion` auf die Zeile */
    async function beimAendern<T>(id: string, archivieren: boolean, aktion: () => Promise<T>): Promise<T> {
      let laeuft: Promise<T> | undefined;
      await sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'test:andere', true)`;
        const [backend] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await tx`select id from cost_centers where id = ${id} for update`;
        laeuft = aktion();
        laeuft.catch(() => {});
        await vi.waitFor(
          async () => expect(await tx`select pid from pg_locks where not granted and ${backend!.pid} = any(pg_blocking_pids(pid))`).not.toHaveLength(0),
          { timeout: 10_000, interval: 20 },
        );
        if (archivieren) await tx`update cost_centers set archived_at = now(), updated_at = now() where id = ${id}`;
        else await tx`update cost_centers set name = 'Photovoltaik B', updated_at = now() where id = ${id}`;
      });
      return laeuft!;
    }

    it("kommt die Übernahme der Rechnung durch", async () => {
      await firma("SKR03", "soll");
      const b = await betriebe();
      const { id } = await beimAendern(b.kost1Id, false, () => uebernehmen({ kost1Id: b.kost1Id }));
      expect(await sql`select distinct kost1_id from invoice_lines where invoice_id = ${id}`).toEqual([{ kost1_id: b.kost1Id }]);
    });

    it("lehnt die Übernahme eine gerade archivierte ab", async () => {
      await firma("SKR03", "soll");
      const b = await betriebe();
      await expect(beimAendern(b.kost1Id, true, () => uebernehmen({ kost1Id: b.kost1Id }))).rejects.toThrow("Die Kostenstelle „PV_1“ ist archiviert.");
      expect(await sql`select 1 from invoices`).toHaveLength(0);
    });

    it.each(["Storno", "Korrektur"] as const)("kommt die Übernahme durch: %s", async (art) => {
      await firma("SKR03", "soll");
      const b = await betriebe();
      await uebernehmen({ kost1Id: b.kost1Id });
      const { id } = await beimAendern(b.kost1Id, false, art === "Storno" ? stornieren : korrigieren);
      expect(await sql`select distinct kost1_id from invoice_lines where invoice_id = ${id}`).toEqual([{ kost1_id: b.kost1Id }]);
    });
  });

  it.each([
    { name: "Leistung vor der Zahlung", gmbh: false, leistung: "2026-10-01", kontenrahmen: "SKR03", versteuerung: "ist" },
    { name: "Vorauszahlung bei Bilanzierung (#3728)", gmbh: true, leistung: "2026-11-15", kontenrahmen: "SKR04", versteuerung: "soll" },
  ] as const)("bucht wie eine eigene Rechnung mit denselben Kostenstellen: $name", async ({ gmbh, leistung, kontenrahmen, versteuerung }) => {
    const lauf = async (anlegen: (kost: { kost1Id: string; kost2Id: string }) => Promise<{ id: string }>) => {
      await leeren(sql)`truncate seals, audit_log, company, invoice_settlements, invoices, invoice_number_counters, contacts, journal_entries, cash_entries,
        cost_centers cascade`;
      await firma(kontenrahmen, versteuerung, { gmbh });
      const kost1Id = await kst.createCostCenter(actor, { dimension: "kost1", code: "PV_1", name: "Photovoltaik" });
      const kost2Id = await kst.createCostCenter(actor, { dimension: "kost2", code: "PROJEKT", name: "Projekt" });
      const { id } = await anlegen({ kost1Id, kost2Id });
      await zahlen(id, 50_000);
      return journal();
    };
    const daten = { contactId, issueDate: "2026-10-02", serviceFrom: leistung, serviceTo: leistung };
    const eigene = await lauf(async (kost) => {
      const entwurf = await invoices.createDraft(actor, {
        ...{ ...daten, contactId, paymentTermDays: 14, format: "zugferd", note: "" },
        lines: zeilen.map((zeile) => ({ ...zeile, ...kost })),
      });
      return invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    });
    const fremde = await lauf((kost) =>
      invoices.adoptForeignInvoice(
        actor,
        {
          ...{ ...daten, contactId, ...kost, number: "SHOP-1042", dueDate: "2026-10-16" },
          taxes: [
            { rate: 1900, net: 100_000, tax: 19_000 },
            { rate: 700, net: 10_000, tax: 700 },
          ],
        },
        rechnungPdf,
        kleinunternehmerStand,
      ),
    );
    expect(fremde).toEqual(eigene);
    expect(fremde.filter((zeile) => zeile.includes("K1:PV_1 K2:PROJEKT")).length).toBeGreaterThanOrEqual(2);
  });

  it("ohne Kostenstelle trägt keine Zeile eine, und alles steht beim ersten Betrieb", async () => {
    await firma("SKR03", "ist");
    const b = await betriebe();
    const { id } = await uebernehmen();
    await zahlen(id, 129_700);
    expect(await sql`select 1 from journal_lines where kost1 is not null or kost2 is not null`).toHaveLength(0);
    const { je } = (await reports.euerJeBetrieb(2026))!;
    expect([je.get(b.beratung)!.euer.gewinn, je.get(b.pv)!.euer.gewinn]).toEqual([129_700, 0]);
  });

  it("der DATEV-Export enthält KOST1 und KOST2", async () => {
    await firma("SKR03", "soll");
    const b = await betriebe();
    await uebernehmen({ kost1Id: b.kost1Id, kost2Id: b.kost2Id });
    const { bytes } = await reports.datevExport(2026, new Date("2026-12-01"));
    const saetze = parseDatevBuchungsstapel(bytes).bookings.map((x) => [x.account, x.contraAccount, x.amount, x.costCenter1, x.costCenter2]);
    // Wie bei eigenen Rechnungen: Die Erlöse tragen beide, die Sätze der Steuerkonten keine (datev-steuerzeilen.test.ts)
    expect(saetze.sort()).toEqual([
      ["1400", "1761", 700, "", ""],
      ["1400", "1766", 19_000, "", ""],
      ["1400", "8300", 10_000, "PV_1", "PROJEKT"],
      ["1400", "8400", 100_000, "PV_1", "PROJEKT"],
      ["1761", "1771", 700, "", ""],
      ["1766", "1776", 19_000, "", ""],
    ]);
  });

  it("lehnt archivierte, unbekannte und vertauschte Kostenstellen ab und legt nichts an", async () => {
    await firma("SKR03", "ist");
    const b = await betriebe();
    await kst.setCostCenterArchived(actor, b.kost2Id, true);
    await expect(uebernehmen({ kost2Id: b.kost2Id })).rejects.toThrow("Die Kostenstelle „PROJEKT“ ist archiviert.");
    await expect(uebernehmen({ kost1Id: crypto.randomUUID() })).rejects.toThrow("Kostenstelle nicht gefunden.");
    await expect(uebernehmen({ kost2Id: b.kost1Id })).rejects.toThrow("Die Kostenstelle gehört zu KOST1.");
    expect(await sql`select 1 from invoices`).toHaveLength(0);
  });

  it.each(["SKR03", "SKR04"] as const)("%s: mit Sphären ist eine KOST1 mit Sphäre Pflicht, Storno und Korrektur erben sie", async (kontenrahmen) => {
    await firma(kontenrahmen, "soll", { gmbh: true, sphaeren: true });
    const ohne = await kst.createCostCenter(actor, { dimension: "kost1", code: "ALT", name: "Alt" });
    const zweck = await kst.createCostCenter(actor, { dimension: "kost1", code: "ZWECK", name: "Zweckbetrieb", sphaere: "zweckbetrieb" });
    await expect(uebernehmen()).rejects.toThrow(/Noch nicht bereit: Rechnung ohne Sphäre; wähle im Formular unter „Kostenstellen“/);
    await expect(uebernehmen({ kost1Id: ohne })).rejects.toThrow(/Rechnung \(KOST1 „ALT“\) ohne Sphäre/);
    expect(await sql`select 1 from invoices`).toHaveLength(0);

    await uebernehmen({ kost1Id: zweck });
    await korrigieren();
    const bericht = await reports.sphaerenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1 });
    expect(bericht!.gruppen.filter((g) => g.ertrag !== 0).map((g) => [g.gruppe, g.ertrag])).toEqual([["zweckbetrieb", 100_000]]);
  });

  it("schlägt die Kostenstellen aus den Angaben der REST-API vor; eine seither archivierte steht als Hinweis da", async () => {
    await firma("SKR03", "ist");
    const b = await betriebe();
    const angaben = { kost1: "PV_1", kost2: "PROJEKT" };
    expect(await invoices.foreignInvoiceProposal(datei(rechnungPdf), angaben)).toMatchObject({ kost1Id: b.kost1Id, kost2Id: b.kost2Id, warnings: [] });
    await kst.setCostCenterArchived(actor, b.kost1Id, true);
    const danach = await invoices.foreignInvoiceProposal(datei(rechnungPdf), angaben);
    expect(danach).toMatchObject({ kost1Id: null, kost2Id: b.kost2Id, warnings: ["Die Kostenstelle KOST1 „PV_1“ ist archiviert."] });
    // Storno und Korrektur erben die Kostenstellen der Rechnung; die Angaben gelten nicht
    await uebernehmen({ kost2Id: b.kost2Id });
    expect(await invoices.foreignInvoiceProposal(datei(korrekturPdf), angaben)).toMatchObject({ kost1Id: null, kost2Id: null, warnings: [] });
  });
});
