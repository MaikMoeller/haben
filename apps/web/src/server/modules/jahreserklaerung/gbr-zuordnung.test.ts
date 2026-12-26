import { formatEuro } from "@haben/core";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const actor = "test-user";

/*
 * Nachträgliche Zuordnung (#2540): Eine Einlage oder Entnahme ohne Gesellschafter an der Buchung (Import, Dauerbeleg,
 * Altbestand) lässt sich einem Gesellschafter zuordnen. Die Zuordnung steht in gbr_assignments neben dem festgeschriebenen
 * Journal, das unverändert bleibt; jede Zuordnung ist eine neue Zeile mit wer, wann, vorher und nachher. Ein Storno folgt
 * der Zuordnung der aufgehobenen Buchung.
 */
describe.skipIf(!testDatabaseUrl)("GbR: nachträgliche Zuordnung zu einem Gesellschafter (Postgres)", () => {
  let sql: postgres.Sql;
  let stammdaten: typeof import("../stammdaten/index.ts");
  let jahreserklaerung: typeof import("./index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let gbr: typeof import("./gbr.ts");
  let zuordnung: typeof import("./gbr-zuordnung.ts");
  let bank: typeof import("../bank/index.ts");
  let archiv: typeof import("../archiv/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    stammdaten = await import("../stammdaten/index.ts");
    jahreserklaerung = await import("./index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    gbr = await import("./gbr.ts");
    zuordnung = await import("./gbr-zuordnung.ts");
    bank = await import("../bank/index.ts");
    archiv = await import("../archiv/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate gbr_assignments, cash_entries, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, annual_submissions, gbr_capital_openings,
      gbr_shares, gbr_partners, company cascade`;
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", rechtsform: "gbr" | "einzelunternehmen" = "gbr") {
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, rechtsform, kontenrahmen, versteuerung)
      values (1, 'Testgesellschaft GbR', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', ${rechtsform}, ${kontenrahmen}, ${versteuerung})`;
    if (rechtsform !== "gbr") return;
    await stammdaten.saveGbrPartner(actor, { number: 1, name: "Testperson A" });
    await stammdaten.saveGbrPartner(actor, { number: 2, name: "Testperson B" });
  }

  /** Buchung auf ein Privatkonto ohne Gesellschafter, wie aus dem Import oder von vor #2540 */
  const buchung = (lines: { account: string; debit: number; credit: number; taxCode?: "USt19" }[], partnerNumber?: number, date = "2025-05-02") =>
    buchhaltung.createManualEntry(actor, { date, description: "Privat", lines, partnerNumber }, "2026-01-15");

  const report = (year = 2025) => jahreserklaerung.gbrReport(year, 0);

  const protokoll = (entryId: string) =>
    sql`select version, partner_number, previous_partner_number, created_by from gbr_assignments
      where journal_entry_id = ${entryId} order by version`;

  it("das Protokoll nennt den Namen auch, wenn der Zugang entfernt ist (#3937)", async () => {
    await firma("SKR03", "ist");
    await sql`insert into "user" (id, name, email) values (${actor}, 'Erika Muster', 'erika@example.de')`;
    const id = await buchung([
      { account: "1800", debit: 11_900, credit: 0 },
      { account: "8400", debit: 0, credit: 11_900, taxCode: "USt19" },
    ]);
    await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 2 });
    const name = async () => (await jahreserklaerung.gbrOhneZuordnung(2025))[0]?.protokoll[0]?.createdByName;
    expect(await name()).toBe("Erika Muster");
    await sql`delete from "user" where id = ${actor}`;
    expect(await name()).toBe("Erika Muster");
  });

  // Einlage: privat bezahlter Bürobedarf (Aufwand an Privateinlage); Bankkonten führt das Nebenbuch Bank, nicht die manuelle Buchung
  for (const [kontenrahmen, versteuerung, privat, einlage, erloes, aufwand] of [
    ["SKR03", "ist", "1800", "1890", "8400", "4930"],
    ["SKR04", "soll", "2100", "2180", "4400", "6815"],
  ] as const) {
    it(`ordnet eine Entnahme ohne Gesellschafter zu, ohne das Journal zu ändern, mit Protokoll (${kontenrahmen}, ${versteuerung})`, async () => {
      await firma(kontenrahmen, versteuerung);
      const id = await buchung([
        { account: privat, debit: 11_900, credit: 0 },
        { account: erloes, debit: 0, credit: 11_900, taxCode: "USt19" },
      ]);
      const vorher = await sql`select e.*, s.digest from journal_entries e left join seals s on s.table_name = 'journal_entries' and s.row_id = e.id
        where e.id = ${id}`;
      expect((await report()).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 11_900 });
      expect(await jahreserklaerung.gbrOhneZuordnung(2025)).toMatchObject([
        { entryId: id, date: "2025-05-02", einlagen: 0, entnahmen: 11_900, partnerNumber: null, protokoll: [] },
      ]);

      await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 2 });
      expect((await report()).rows).toMatchObject([
        { number: 1, entnahmen: 0 },
        { number: 2, entnahmen: 11_900 },
      ]);
      expect((await report()).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 0 });

      await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 });
      expect((await report()).rows).toMatchObject([
        { number: 1, entnahmen: 11_900 },
        { number: 2, entnahmen: 0 },
      ]);
      expect(await protokoll(id)).toEqual([
        { version: 1, partner_number: 2, previous_partner_number: null, created_by: actor },
        { version: 2, partner_number: 1, previous_partner_number: 2, created_by: actor },
      ]);
      const [liste] = await jahreserklaerung.gbrOhneZuordnung(2025);
      expect(liste).toMatchObject({ entryId: id, partnerNumber: 1, protokoll: [{ partnerNumber: 2 }, { partnerNumber: 1, previousPartnerNumber: 2 }] });
      expect(liste?.protokoll[0]?.createdAt).toBeInstanceOf(Date);

      const nachher = await sql`select e.*, s.digest from journal_entries e left join seals s on s.table_name = 'journal_entries' and s.row_id = e.id
        where e.id = ${id}`;
      expect(nachher).toEqual(vorher);
      expect(nachher[0]?.gbr_partner_number).toBeNull();
    }, 60_000);

    it(`Storno folgt der Zuordnung der aufgehobenen Buchung (${kontenrahmen}, ${versteuerung})`, async () => {
      await firma(kontenrahmen, versteuerung);
      const id = await buchung([
        { account: aufwand, debit: 50_000, credit: 0 },
        { account: einlage, debit: 0, credit: 50_000 },
      ]);
      await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 });
      expect((await report()).rows[0]).toMatchObject({ number: 1, einlagen: 50_000 });
      await buchhaltung.reverseManualEntry(actor, id, undefined, "2025-05-10");
      const r = await report();
      expect(r.rows).toMatchObject([
        { number: 1, einlagen: 0 },
        { number: 2, einlagen: 0 },
      ]);
      expect(r.ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 0 });
      // Im selben Jahr aufgehobene Paare stehen nicht mehr in der Liste
      expect(await jahreserklaerung.gbrOhneZuordnung(2025)).toEqual([]);
    }, 60_000);

    it(`Storno im Folgejahr: die Buchung bleibt in der Liste ihres Jahres, die Zuordnung gilt in beiden Jahren (${kontenrahmen})`, async () => {
      await firma(kontenrahmen, versteuerung);
      const id = await buchung(
        [
          { account: privat, debit: 11_900, credit: 0 },
          { account: erloes, debit: 0, credit: 11_900, taxCode: "USt19" },
        ],
        undefined,
        "2025-12-20",
      );
      // Nach der Abgabe für 2025 landet der Storno am Tag des Stornierens im Folgejahr (periodReported)
      await sql`insert into annual_submissions (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml)
        values ('euer', 2025, 'send', true, 0, 'Testübermittlung', '{"unveraendert": true}'::jsonb, '<x/>', '<x/>', '<x/>')`;
      const storno = await buchhaltung.reverseManualEntry(actor, id, undefined, "2026-01-10");
      expect((await sql`select date::text as date from journal_entries where id = ${storno}`)[0]?.date).toBe("2026-01-10");
      expect((await report(2025)).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 11_900 });
      expect(await jahreserklaerung.gbrOhneZuordnung(2025)).toMatchObject([{ entryId: id, entnahmen: 11_900 }]);
      expect(await jahreserklaerung.gbrOhneZuordnung(2026)).toEqual([]);
      // Das Kapitalkonto 2026 nennt den Storno ohne Zuordnung mit dem Jahr, in dem man zuordnet
      expect((await jahreserklaerung.gbrKapitalkonten(2026)).ohneZuordnung).toEqual([
        { year: 2025, einlagen: 0, entnahmen: 11_900, stornoAus: [] },
        { year: 2026, einlagen: 0, entnahmen: -11_900, stornoAus: [2025] },
      ]);
      await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 });
      expect((await jahreserklaerung.gbrKapitalkonten(2026)).ohneZuordnung).toEqual([]);
      expect((await report(2025)).rows[0]).toMatchObject({ number: 1, entnahmen: 11_900 });
      expect((await report(2026)).rows[0]).toMatchObject({ number: 1, entnahmen: -11_900 });
      expect((await report(2025)).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 0 });
      expect((await report(2026)).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 0 });
    }, 60_000);

    it(`Kapitalkonto übernimmt die Zuordnung (${kontenrahmen})`, async () => {
      await firma(kontenrahmen, versteuerung);
      const id = await buchung([
        { account: aufwand, debit: 30_000, credit: 0 },
        { account: einlage, debit: 0, credit: 30_000 },
      ]);
      expect((await jahreserklaerung.gbrKapitalkonten(2025, 0)).ohneZuordnung).toEqual([{ year: 2025, einlagen: 30_000, entnahmen: 0, stornoAus: [] }]);
      await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 2 });
      const kapital = await jahreserklaerung.gbrKapitalkonten(2025, 0);
      expect(kapital.ohneZuordnung).toEqual([]);
      expect(kapital.konten[1]).toMatchObject({ number: 2, einlagen: 30_000, ende: 30_000 });
    }, 60_000);
  }

  it("lehnt ab: Gesellschafter an der Buchung, Storno, ohne Privatkonto, unbekannter Gesellschafter, gleiche Zuordnung, fremde Buchung", async () => {
    await firma("SKR03", "ist");
    const privat = (partnerNumber?: number) =>
      buchung(
        [
          { account: "4930", debit: 1_000, credit: 0 },
          { account: "1890", debit: 0, credit: 1_000 },
        ],
        partnerNumber,
      );
    const mitGesellschafter = await privat(1);
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: mitGesellschafter, partnerNumber: 2 })).rejects.toThrow(
      "Der Gesellschafter steht schon an der Buchung. Storniere sie und buche sie neu.",
    );
    const ohne = await privat();
    const storno = await buchhaltung.reverseManualEntry(actor, ohne, undefined, "2025-05-10");
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: storno, partnerNumber: 2 })).rejects.toThrow(
      "Ein Storno folgt der Zuordnung der aufgehobenen Buchung.",
    );
    const betrieblich = await buchung([
      { account: "4930", debit: 1_000, credit: 0 },
      { account: "8400", debit: 0, credit: 1_000, taxCode: "USt19" },
    ]);
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: betrieblich, partnerNumber: 1 })).rejects.toThrow(
      "Zuordnen lassen sich nur Einlagen und Entnahmen.",
    );
    const offen = await privat();
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: offen, partnerNumber: 7 })).rejects.toThrow("Gesellschafter nicht gefunden.");
    await jahreserklaerung.assignGbrPartner(actor, { entryId: offen, partnerNumber: 1 });
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: offen, partnerNumber: 1 })).rejects.toThrow(
      "Die Buchung ist diesem Gesellschafter schon zugeordnet.",
    );
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: "00000000-0000-4000-8000-000000000000", partnerNumber: 1 })).rejects.toThrow(
      "Buchung nicht gefunden.",
    );
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: "keine-id", partnerNumber: 1 } as never)).rejects.toThrow("Buchung ungültig.");
    for (const partnerNumber of [0, 1.5, 10_000]) {
      await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: offen, partnerNumber })).rejects.toThrow("Beteiligtennummer von 1 bis 9999.");
    }
    // Keine Ablehnung hinterlässt eine Zeile: Im Protokoll steht nur die eine gelungene Zuordnung
    expect(await sql`select journal_entry_id, version, partner_number from gbr_assignments`).toEqual([
      { journal_entry_id: offen, version: 1, partner_number: 1 },
    ]);
  }, 60_000);

  it("die Liste nennt nur Buchungen ohne Gesellschafter an der Buchung", async () => {
    await firma("SKR03", "ist");
    const entnahme = (partnerNumber?: number) =>
      buchung(
        [
          { account: "1800", debit: 5_000, credit: 0 },
          { account: "8400", debit: 0, credit: 5_000, taxCode: "USt19" },
        ],
        partnerNumber,
      );
    await entnahme(1);
    const ohne = await entnahme();
    expect((await jahreserklaerung.gbrOhneZuordnung(2025)).map((b) => b.entryId)).toEqual([ohne]);
  }, 60_000);

  it("Storno aus dem Vorjahr zählt nur auf einem Privatkonto seines Kontenrahmens", async () => {
    await firma("SKR03", "ist");
    // 2026 mit einer Entnahme auf 1800 (SKR03); daneben der Storno einer SKR04-Buchung von 2025, dort ist 1800 die Bank
    await buchung(
      [
        { account: "1800", debit: 5_000, credit: 0 },
        { account: "8400", debit: 0, credit: 5_000, taxCode: "USt19" },
      ],
      undefined,
      "2026-01-10",
    );
    // Altbestand aus der Zeit vor einem Wechsel des Kontenrahmens nachstellen (an den Triggern vorbei, wie ohneGesellschafter)
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const [alt] = await tx`insert into journal_entries(date, description, source_type, source_id, kontenrahmen)
        values('2025-11-03', 'Erlös auf der Bank', 'import', gen_random_uuid(), 'SKR04') returning id`;
      await tx`insert into journal_lines(entry_id, account, debit, credit) values (${alt!.id}, '1800', 2380, 0), (${alt!.id}, '4400', 0, 2380)`;
      const [storno] = await tx`insert into journal_entries(date, description, source_type, source_id, kontenrahmen, reverses_id)
        values('2026-01-05', 'Storno: Erlös auf der Bank', 'import', gen_random_uuid(), 'SKR04', ${alt!.id}) returning id`;
      await tx`insert into journal_lines(entry_id, account, debit, credit) values (${storno!.id}, '1800', 0, 2380), (${storno!.id}, '4400', 2380, 0)`;
    });
    expect(await zuordnung.stornoJahreOhneZuordnung(2026)).toEqual([]);
  }, 60_000);

  it("außerhalb der GbR abgelehnt", async () => {
    await firma("SKR03", "ist", "einzelunternehmen");
    const id = await buchung([
      { account: "4930", debit: 1_000, credit: 0 },
      { account: "1890", debit: 0, credit: 1_000 },
    ]);
    await expect(jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 })).rejects.toThrow(
      "Die Gesellschafterauswahl gilt für Einlagen und Entnahmen einer GbR.",
    );
  }, 60_000);

  it("das Protokoll ist nur anhängbar: Ändern, Löschen und Leeren lehnt die Datenbank ab", async () => {
    await firma("SKR04", "ist");
    const id = await buchung([
      { account: "6815", debit: 1_000, credit: 0 },
      { account: "2180", debit: 0, credit: 1_000 },
    ]);
    await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 });
    await expect(sql`update gbr_assignments set partner_number = 2`).rejects.toThrow("gbr_assignments darf nur ergänzt werden");
    await expect(sql`delete from gbr_assignments`).rejects.toThrow("gbr_assignments darf nur ergänzt werden");
    await expect(sql`truncate gbr_assignments`).rejects.toThrow("gbr_assignments darf nicht geleert werden");
    const [audit] = await sql`select count(*)::int as n from audit_log l join gbr_assignments a on a.id::text = l.row_id
      where l.table_name = 'gbr_assignments' and l.action = 'INSERT' and a.journal_entry_id = ${id}`;
    expect(audit?.n).toBe(1);
  }, 60_000);

  it("nach dem Vermerk: eine nachträgliche Zuordnung im abgegebenen Jahr steht als Abweichung da", async () => {
    await firma("SKR03", "ist");
    await stammdaten.saveGbrShares(actor, 2025, [
      { partnerNumber: 1, weight: 1 },
      { partnerNumber: 2, weight: 1 },
    ]);
    const id = await buchung([
      { account: "1800", debit: 20_000, credit: 0 },
      { account: "8400", debit: 0, credit: 20_000, taxCode: "USt19" },
    ]);
    const vorher = await report();
    await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 2 });
    expect(gbr.feststellungAbweichungen(vorher, await report())).toEqual([
      `2 · Testperson B: Entnahmen ${formatEuro(20_000)} statt ${formatEuro(0)}`,
      `Ohne Zuordnung: Entnahmen ${formatEuro(0)} statt ${formatEuro(20_000)}`,
    ]);
  }, 60_000);

  /** Altbestand von vor #639 nachstellen: die Buchung ohne Gesellschafter (an Triggern und Siegel vorbei) */
  const ohneGesellschafter = (entryId: string) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update journal_entries set gbr_partner_number = null where id = ${entryId}`;
    });

  // Vortrag nach einer Zuordnung, mit Gewinnanteil und Einlage und Entnahme gemischt
  it("Endstand 2025 ist nach Zuordnungen der Anfangsstand 2026, mit Gewinnanteil, Einlage und Entnahme", async () => {
    await firma("SKR03", "ist");
    await stammdaten.saveGbrShares(actor, 2025, [
      { partnerNumber: 1, weight: 1 },
      { partnerNumber: 2, weight: 1 },
    ]);
    const entnahme = await buchung([
      { account: "1800", debit: 11_900, credit: 0 },
      { account: "8400", debit: 0, credit: 11_900, taxCode: "USt19" },
    ]);
    const einlage = await buchung([
      { account: "4930", debit: 3_000, credit: 0 },
      { account: "1890", debit: 0, credit: 3_000 },
    ]);
    await jahreserklaerung.assignGbrPartner(actor, { entryId: entnahme, partnerNumber: 1 });
    await jahreserklaerung.assignGbrPartner(actor, { entryId: einlage, partnerNumber: 1 });
    const k2025 = await jahreserklaerung.gbrKapitalkonten(2025);
    const k2026 = await jahreserklaerung.gbrKapitalkonten(2026);
    // Ist: Einnahme 119,00 € (mit Umsatzsteuer) − Aufwand 30,00 € = Gewinn 89,00 €, je Gesellschafter 44,50 €
    expect(k2025.konten.map((k) => [k.number, k.anfang, k.gewinnanteil, k.einlagen, k.entnahmen, k.ende])).toEqual([
      [1, 0, 4_450, 3_000, 11_900, -4_450],
      [2, 0, 4_450, 0, 0, 4_450],
    ]);
    expect(k2026.konten.map((k) => [k.number, k.anfang])).toEqual([
      [1, -4_450],
      [2, 4_450],
    ]);
    expect(k2025.ohneZuordnung).toEqual([]);
  }, 60_000);

  it("Bankzuordnung aus dem Altbestand zeigt den nachträglich zugeordneten Gesellschafter", async () => {
    await firma("SKR03", "ist");
    const [account] = await sql`insert into bank_accounts (name, iban) values ('Testkonto', 'DE02120300000000202051') returning id`;
    const [batch] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${account!.id}, 'test.csv', 'test', 'swan', 1, 0) returning id`;
    const [movement] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, dedup_hash)
      values (${account!.id}, ${batch!.id}, '2025-04-15', -748, 'test') returning id`;
    await bank.allocate(actor, { kind: "privat", transactionId: movement!.id as string, amount: -748, partnerNumber: 2 });
    const [entry] = await sql`select id from journal_entries where source_type = 'allocation'`;
    await ohneGesellschafter(entry!.id);
    expect((await bank.transactionDetail(movement!.id))?.allocations[0]).toMatchObject({ gbrPartner: null });
    await jahreserklaerung.assignGbrPartner(actor, { entryId: entry!.id, partnerNumber: 1 });
    expect((await bank.transactionDetail(movement!.id))?.allocations[0]).toMatchObject({ gbrPartner: "1 Testperson A" });
  }, 60_000);

  it("Zuordnung ändern nach dem Storno: der Storno folgt der neuen Zuordnung", async () => {
    await firma("SKR04", "soll");
    const id = await buchung(
      [
        { account: "2100", debit: 11_900, credit: 0 },
        { account: "4400", debit: 0, credit: 11_900, taxCode: "USt19" },
      ],
      undefined,
      "2025-12-20",
    );
    await sql`insert into annual_submissions (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml)
      values ('euer', 2025, 'send', true, 0, 'Testübermittlung', '{"unveraendert": true}'::jsonb, '<x/>', '<x/>', '<x/>')`;
    await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 1 });
    await buchhaltung.reverseManualEntry(actor, id, undefined, "2026-01-10");
    await jahreserklaerung.assignGbrPartner(actor, { entryId: id, partnerNumber: 2 });
    expect((await report(2025)).rows.map((r) => [r.number, r.entnahmen])).toEqual([
      [1, 0],
      [2, 11_900],
    ]);
    expect((await report(2026)).rows.map((r) => [r.number, r.entnahmen])).toEqual([
      [1, 0],
      [2, -11_900],
    ]);
    expect((await protokoll(id)).map((z) => [z.version, z.partner_number, z.previous_partner_number])).toEqual([
      [1, 1, null],
      [2, 2, 1],
    ]);
  }, 60_000);

  it("Storno einer zugeordneten Bareinlage aus dem Altbestand gleicht beim Gesellschafter aus", async () => {
    await firma("SKR03", "ist");
    const kasse = await bank.createCashEntry(actor, { kind: "einlage", date: "2025-03-03", amount: 12_345, partnerNumber: 2 }, "2026-01-15");
    const [zeile] = await sql`select journal_entry_id as id from cash_entries`;
    await ohneGesellschafter(zeile!.id);
    await jahreserklaerung.assignGbrPartner(actor, { entryId: zeile!.id, partnerNumber: 1 });
    expect((await report()).rows[0]).toMatchObject({ number: 1, einlagen: 12_345 });
    await bank.reverseCashEntry(actor, kasse.id, "2025-03-10");
    expect((await report()).rows.map((r) => [r.number, r.einlagen])).toEqual([
      [1, 0],
      [2, 0],
    ]);
    expect((await report()).ohneZuordnung).toEqual({ einlagen: 0, entnahmen: 0 });
    expect((await bank.cashBook(2025)).entries.map((e) => e.partnerNumber)).toEqual([1, 1]);
  }, 60_000);

  it("Kassenbuch und Journal im Jahresarchiv zeigen die Zuordnung einer Bareinlage aus dem Altbestand", async () => {
    await firma("SKR03", "ist");
    await bank.createCashEntry(actor, { kind: "einlage", date: "2025-03-03", amount: 12_345, partnerNumber: 2 }, "2026-01-15");
    const [kasse] = await sql`select journal_entry_id as id from cash_entries`;
    await ohneGesellschafter(kasse!.id);
    expect((await bank.cashBook(2025)).entries[0]).toMatchObject({ partnerNumber: null });
    await jahreserklaerung.assignGbrPartner(actor, { entryId: kasse!.id, partnerNumber: 1 });
    expect((await bank.cashBook(2025)).entries[0]).toMatchObject({ partnerNumber: 1, partnerName: "Testperson A" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of archiv.exportYear(2025, new Date("2026-01-15T10:00:00Z"))) chunks.push(chunk);
    const journal = new TextDecoder()
      .decode(unzipSync(Buffer.concat(chunks))["buchungen/journal.csv"])
      .split("\r\n")
      .filter(Boolean);
    const spalte = journal[0]!.split(";").findIndex((h) => h.includes("Beteiligtennummer"));
    expect(new Set(journal.slice(1).map((z) => z.split(";")[spalte]))).toEqual(new Set(["1"]));
  }, 60_000);
});
