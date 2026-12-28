import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { EmployeeInput } from "../lohn/employees.ts";

/*
 * SEPA-Datei aus festgeschriebenen Lohnabrechnungen (#2889) mit Postgres: welche Abrechnungen in die Datei können, was
 * festgehalten wird und wie eine schon erzeugte oder abgebuchte Zahlung kenntlich ist. Gebucht wird dabei nichts.
 */

const ACCOUNT_IBAN = "DE89370400440532013000";
const IBAN_MIA = "DE02120300000000202051";
const IBAN_NEU = "DE75512108001245126199";

const MINIJOB: EmployeeInput = {
  vorname: "Mia",
  nachname: "Aushilfe",
  strasse: "Lindenweg 1",
  plz: "28195",
  ort: "Bremen",
  geburtsdatum: "1990-04-12",
  steuerId: "57549285017",
  steuerklasse: 1,
  art: "minijob",
  monatsgehalt: 500_00,
  krankenversicherung: "gesetzlich",
  zusatzbeitrag: 290,
  eintritt: "2024-01-01",
  iban: IBAN_MIA,
  svNummer: "12120480m123",
  personengruppe: "109",
  beitragsgruppen: "6500",
  u1Satz: 80,
  u2Satz: 22,
  // Ohne Eigenanteil zur Rentenversicherung ist die Auszahlung das volle Entgelt
  rvBefreit: true,
};
const OHNE_IBAN: EmployeeInput = { ...MINIJOB, vorname: "Ben", nachname: "Ohnekonto", steuerId: "86095742719", iban: "" };

describe.skipIf(!testDatabaseUrl)("Lohnzahlungen als SEPA-Datei (Postgres)", () => {
  let lohn: typeof import("../lohn/index.ts");
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const now = new Date("2026-10-28T08:00:00Z");

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("../lohn/index.ts");
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04" = "SKR03") {
    await leeren(sql)`truncate sepa_payslip_items, sepa_transfer_items, sepa_transfers, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, year_closings, payslip_cancellations, payslips, payroll_runs, employees, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${ACCOUNT_IBAN}, 'COBADEFFXXX', ${kontenrahmen}, 'ist', 'einzelunternehmen')`;
    const [konto] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Geschäftskonto', ${ACCOUNT_IBAN}) returning id`;
    return konto!.id;
  }

  async function mitarbeiter(input: EmployeeInput) {
    return lohn.saveEmployee(actor, null, input);
  }

  async function festschreiben(month = 10, year = 2026) {
    await lohn.abrechnen(actor, { year, month, zahltag: `${year}-${String(month).padStart(2, "0")}-28` });
    const entwuerfe = await sql<{ id: string }[]>`select id from payslips where locked_at is null`;
    for (const { id } of entwuerfe) await lohn.festschreiben(actor, { id }, "2026-10-28");
  }

  const zahlungen = () => bank.lohnZahlungen(2026, 10);
  const ids = async () => (await zahlungen()).abrechnungen.filter((a) => !a.problem).map((a) => a.payslipId);

  it("bietet nur festgeschriebene, nicht stornierte Abrechnungen an und nennt, wo die IBAN fehlt", async () => {
    const kontoId = await firma();
    await mitarbeiter(MINIJOB);
    await mitarbeiter(OHNE_IBAN);
    await lohn.abrechnen(actor, { year: 2026, month: 10, zahltag: "2026-10-30" });
    expect((await zahlungen()).abrechnungen).toEqual([]);

    await festschreiben();
    const { abrechnungen } = await zahlungen();
    expect(abrechnungen).toMatchObject([
      { name: "Mia Aushilfe", amount: 500_00, iban: IBAN_MIA, problem: null, warning: null, zahltag: "2026-10-28", ueberweisungen: [] },
      { name: "Ben Ohnekonto", problem: expect.stringContaining("IBAN fehlt") },
    ]);

    await expect(
      bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [abrechnungen[1]!.payslipId] }, now),
    ).rejects.toThrow("IBAN fehlt");
    await expect(
      bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-27", payslipIds: [abrechnungen[0]!.payslipId] }, now),
    ).rejects.toThrow("Vergangenheit");

    await lohn.stornieren(actor, { id: abrechnungen[0]!.payslipId, grund: "Test" }, "2026-10-28");
    expect((await zahlungen()).abrechnungen.map((a) => a.name)).toEqual(["Ben Ohnekonto"]);
    await expect(
      bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [abrechnungen[0]!.payslipId] }, now),
    ).rejects.toThrow("nicht mehr");
  });

  it("erzeugt eine pain.001-Datei mit Monat im Verwendungszweck, hält sie unveränderlich fest und bucht nichts", async () => {
    const kontoId = await firma();
    await mitarbeiter(MINIJOB);
    await mitarbeiter({ ...OHNE_IBAN, iban: IBAN_NEU });
    await festschreiben();
    const [{ n: vorher }] = (await sql`select count(*)::int as n from journal_entries`) as unknown as [{ n: number }];

    const datei = await bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: await ids() }, now);

    const xml = (await bank.sepaTransferFile(datei.id))!.xml;
    expect(xml).toContain("<NbOfTxs>2</NbOfTxs>");
    expect(xml).toContain("<CtrlSum>1000.00</CtrlSum>");
    expect(xml).toContain("<Ustrd>Lohn Oktober 2026</Ustrd>");
    expect(xml).toContain(`<IBAN>${IBAN_MIA}</IBAN>`);
    expect(await sql`select creditor_name, creditor_iban, amount::int, remittance from sepa_payslip_items order by creditor_name desc`).toEqual([
      { creditor_name: "Mia Aushilfe", creditor_iban: IBAN_MIA, amount: 500_00, remittance: "Lohn Oktober 2026" },
      { creditor_name: "Ben Ohnekonto", creditor_iban: IBAN_NEU, amount: 500_00, remittance: "Lohn Oktober 2026" },
    ]);
    expect(await sql`select count(*)::int as n from audit_log where table_name = 'sepa_payslip_items'`).toEqual([{ n: 2 }]);
    await expect(sql`update sepa_payslip_items set amount = 1`).rejects.toThrow();
    await expect(sql`delete from sepa_payslip_items`).rejects.toThrow();
    expect(await sql`select count(*)::int as n from journal_entries`).toEqual([{ n: vorher }]);
    expect(await bank.listSepaTransfers()).toMatchObject([{ id: datei.id, lohn: true, numberOfTransactions: 2, controlSum: 1000_00 }]);
    // Siegel früherer Tests zeigen auf geleerte Zeilen; hier zählt, dass das Änderungsprotokoll zur neuen Tabelle passt
    expect(await sql`select art, befund from haben_integrity_problems(100) where art <> 'siegel'`).toEqual([]);
  });

  it("macht eine schon erzeugte Zahlung kenntlich, auch nach Storno", async () => {
    const kontoId = await firma("SKR04");
    const employeeId = await mitarbeiter(MINIJOB);
    await festschreiben();
    const [alt] = await ids();
    const datei = await bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [alt!] }, now);
    expect((await zahlungen()).abrechnungen[0]).toMatchObject({
      ueberweisungen: [{ transferId: datei.id, amount: 500_00, executionDate: "2026-10-30" }],
    });

    await lohn.saveEmployee(actor, employeeId, { ...MINIJOB, iban: IBAN_NEU });
    await lohn.stornieren(actor, { id: alt!, grund: "IBAN" }, "2026-10-28");
    await festschreiben();
    const neu = (await zahlungen()).abrechnungen[0]!;
    expect(neu.payslipId).not.toBe(alt);
    expect(neu).toMatchObject({ iban: IBAN_NEU, ueberweisungen: [{ transferId: datei.id }] });
  });

  it("warnt, wenn die IBAN seit der Abrechnung geändert wurde", async () => {
    await firma();
    const employeeId = await mitarbeiter(MINIJOB);
    await festschreiben();
    await lohn.saveEmployee(actor, employeeId, { ...MINIJOB, iban: IBAN_NEU });
    expect((await zahlungen()).abrechnungen[0]).toMatchObject({ iban: IBAN_NEU, problem: null, warning: expect.stringContaining("geändert") });
  });

  async function lohnBezahlt(kontoId: string, tag: string) {
    const [imp] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, format, sha256, added, skipped)
      values (${kontoId}, 'a.xml', 'camt053', ${tag}, 1, 0) returning id`;
    const [tx] = await sql<{ id: string }[]>`insert into bank_transactions (import_id, bank_account_id, booking_date, value_date, amount, purpose, dedup_hash)
      values (${imp!.id}, ${kontoId}, ${tag}, ${tag}, -50000, 'Gehalt von Hand', ${tag}) returning id`;
    await bank.allocate(actor, { transactionId: tx!.id, kind: "lohn", amount: -500_00 });
  }

  it.each(["SKR03", "SKR04"] as const)("%s: nennt je Monat, was offen ist, wenn weniger offen ist als abzurechnen wäre", async (kontenrahmen) => {
    const kontoId = await firma(kontenrahmen);
    await mitarbeiter(MINIJOB);
    await festschreiben(9);
    await festschreiben(10);
    expect((await bank.lohnZahlungen(2026, 9)).nurNochOffen).toBeNull();

    // September ohne Datei bezahlt: Der offene Oktober darf das nicht verdecken
    await lohnBezahlt(kontoId, "2026-09-30");
    expect((await bank.lohnZahlungen(2026, 9)).nurNochOffen).toBe(0);
    expect((await bank.lohnZahlungen(2026, 10)).nurNochOffen).toBeNull();

    await lohnBezahlt(kontoId, "2026-10-30");
    expect((await bank.lohnZahlungen(2026, 10)).nurNochOffen).toBe(0);
  });

  it("eine stornierte spätere Abrechnung zählt nicht als später offen", async () => {
    await firma();
    await mitarbeiter(MINIJOB);
    await festschreiben(9);
    await festschreiben(10);
    const [okt] = (await bank.lohnZahlungen(2026, 10)).abrechnungen;
    await lohn.stornieren(actor, { id: okt!.payslipId, grund: "Test" }, "2026-10-28");
    expect((await bank.lohnZahlungen(2026, 9)).nurNochOffen).toBeNull();
  });

  it("über den Jahreswechsel: Dezember bezahlt, Januar offen", async () => {
    const kontoId = await firma();
    await mitarbeiter(MINIJOB);
    await festschreiben(12, 2025);
    await festschreiben(1, 2026);
    expect((await bank.lohnZahlungen(2025, 12)).nurNochOffen).toBeNull();
    await lohnBezahlt(kontoId, "2026-01-02");
    expect((await bank.lohnZahlungen(2025, 12)).nurNochOffen).toBe(0);
    expect((await bank.lohnZahlungen(2026, 1)).nurNochOffen).toBeNull();
  });

  it("IBAN außerhalb des EWR kommt nicht in die Datei", async () => {
    const kontoId = await firma();
    await mitarbeiter({ ...MINIJOB, iban: "CH9300762011623852957" });
    await festschreiben(10);
    const [a] = (await bank.lohnZahlungen(2026, 10)).abrechnungen;
    expect(a!.problem).toContain("außerhalb des EWR");
    await expect(bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [a!.payslipId] }, now)).rejects.toThrow(
      "außerhalb des EWR",
    );
  });

  it("eine Datei ohne Lohnpositionen ist keine Lohndatei, auch neben einer", async () => {
    const kontoId = await firma();
    await mitarbeiter(MINIJOB);
    await festschreiben(10);
    const [a] = (await bank.lohnZahlungen(2026, 10)).abrechnungen;
    const lohnDatei = await bank.createLohnTransfer(actor, { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [a!.payslipId] }, now);
    const [beleg] = await sql<
      { id: string }[]
    >`insert into sepa_transfers (bank_account_id, message_id, execution_date, number_of_transactions, control_sum, xml)
      values (${kontoId}, 'HABEN-0000000000000001', '2026-10-30', 1, 100, '<x/>') returning id`;
    const lohnJe = Object.fromEntries((await bank.listSepaTransfers()).map((t) => [t.id, t.lohn]));
    expect(lohnJe).toEqual({ [lohnDatei.id]: true, [beleg!.id]: false });
  });

  it("lehnt eine doppelt gewählte Abrechnung ab", () => {
    const id = "3f0c5a52-6f0e-4b7e-9c39-0d8f6a1b2c3d";
    const auftrag = { bankAccountId: id, executionDate: "2026-10-30" };
    expect(bank.lohnTransferSchema.safeParse({ ...auftrag, payslipIds: [id] }).success).toBe(true);
    expect(bank.lohnTransferSchema.safeParse({ ...auftrag, payslipIds: [id, id] }).success).toBe(false);
  });

  it("nennt nach einem Wechsel des Kontenrahmens keinen unbezahlten Lohn als bezahlt", async () => {
    await firma("SKR03");
    await mitarbeiter(MINIJOB);
    await festschreiben(12, 2025);
    await sql`update company set kontenrahmen = 'SKR04'`;
    expect((await bank.lohnZahlungen(2025, 12)).nurNochOffen).toBeNull();
  });

  it("nennt die neueste Datei zuerst", async () => {
    const kontoId = await firma();
    await mitarbeiter(MINIJOB);
    await festschreiben(10);
    const [a] = (await bank.lohnZahlungen(2026, 10)).abrechnungen;
    const auftrag = { bankAccountId: kontoId, executionDate: "2026-10-30", payslipIds: [a!.payslipId] };
    const erste = await bank.createLohnTransfer(actor, auftrag, now);
    const zweite = await bank.createLohnTransfer(actor, { ...auftrag, executionDate: "2026-10-31" }, now);
    expect((await bank.lohnZahlungen(2026, 10)).abrechnungen[0]!.ueberweisungen.map((u) => u.transferId)).toEqual([zweite.id, erste.id]);
  });
});
