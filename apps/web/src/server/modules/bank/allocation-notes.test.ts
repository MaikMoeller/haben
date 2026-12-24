import { parseDatevBuchungsstapel } from "@haben/import";
import { strFromU8, unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Notiz zur Direktbuchung (#2438) mit Postgres: beim Buchen und später, nur angehängt und im Audit-Log, ohne die
 * versiegelte Zuordnung zu ändern. Sie steht in der Umsatzansicht, in bank/zuordnungen.csv und im DATEV-Buchungstext.
 */

const KONTO = "DE12 1203 0000 1234 5678 90";
const ZWEITKONTO = "DE89 3704 0044 0532 0130 00";

function dkbCsv(rows: [date: string, name: string, amount: string][], konto = KONTO, gegenkonto = "") {
  const header = `"Girokonto";"${konto}"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map(([date, name, amount]) =>
      [date, date, "Gebucht", "Nordlicht", name, "Zahlung", "Ausgang", gegenkonto, amount, "", "", ""].map((c) => `"${c}"`).join(";"),
    )
    .join("\n");
  return { bytes: new TextEncoder().encode(`﻿${header}${columns}${body}\n`), filename: "auszug.csv" };
}

describe.skipIf(!testDatabaseUrl)("Notiz zur Direktbuchung (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let datev: typeof import("../auswertungen/datev-export.ts");
  let exporte: typeof import("../archiv/export.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    datev = await import("../auswertungen/datev-export.ts");
    exporte = await import("../archiv/export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await firma("SKR03", "ist");
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate allocation_notes, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung,
                                   kleinunternehmer, datev_berater_nr, datev_mandant_nr)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, false, '29098', '55003')`;
  }

  async function umsatz(amount = "-90,00") {
    await bank.importStatement(actor, dkbCsv([["07.10.26", "Hafen Immobilien", amount]]), null);
    const [row] = await sql<{ id: string }[]>`select id from bank_transactions`;
    return row!.id;
  }

  const zuordnungen = async (transactionId: string) => (await bank.transactionDetail(transactionId))!.allocations;

  const buchen = (transactionId: string, note?: string, amount = -90_00) => bank.allocate(actor, { kind: "gebuehren", transactionId, amount, note });

  async function datevText() {
    const { bytes } = await datev.datevExport(2026, new Date("2026-12-01T10:00:00Z"));
    return parseDatevBuchungsstapel(bytes).bookings.map((b) => b.text);
  }

  async function zuordnungenCsv() {
    const chunks: Uint8Array[] = [];
    for await (const chunk of exporte.exportYear(2026, new Date("2026-12-01T10:00:00Z"))) chunks.push(chunk);
    const dateien = unzipSync(Buffer.concat(chunks));
    return strFromU8(dateien["bank/zuordnungen.csv"]!);
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: Notiz beim Direkt buchen steht in Ansicht, Jahresarchiv und DATEV, nicht im Journal", async (kontenrahmen, versteuerung) => {
    await firma(kontenrahmen, versteuerung);
    const id = await umsatz();
    await buchen(id, "  Kartengebühr Ausland  ");

    expect((await zuordnungen(id))[0]!.note).toBe("Kartengebühr Ausland");
    expect(await datevText()).toEqual([expect.stringContaining("· Kartengebühr Ausland")]);
    const csv = await zuordnungenCsv();
    expect(csv.split(/\r?\n/)[0]).toMatch(/Zuordnungs-ID;Notiz$/);
    expect(csv).toContain(";Kartengebühr Ausland");
    const [entry] = await sql`select description from journal_entries`;
    expect(entry!.description).not.toContain("Kartengebühr Ausland");
  });

  it("hängt Änderungen an, lässt die Zuordnung unverändert und steht im Audit-Log", async () => {
    const id = await umsatz();
    await buchen(id);
    const [vorher] = await sql`select * from allocations`;
    const zuordnung = vorher!.id as string;

    await bank.saveAllocationNote(actor, zuordnung, "Erste Fassung");
    await bank.saveAllocationNote(actor, zuordnung, "Zweite Fassung");
    // Unverändert gespeichert hängt keine Zeile an
    await bank.saveAllocationNote(actor, zuordnung, "Zweite Fassung");
    expect((await zuordnungen(id))[0]!.note).toBe("Zweite Fassung");
    await bank.saveAllocationNote(actor, zuordnung, "  ");
    expect((await zuordnungen(id))[0]!.note).toBeNull();

    expect((await sql`select note from allocation_notes order by seq`).map((r) => r.note)).toEqual(["Erste Fassung", "Zweite Fassung", ""]);
    expect(
      await sql`select actor, action from audit_log where table_name = 'allocation_notes' and row_id in (select id::text from allocation_notes) order by id`,
    ).toEqual(Array.from({ length: 3 }, () => ({ actor, action: "INSERT" })));
    expect(await sql`select * from allocations`).toEqual([vorher]);
    await expect(sql`update allocation_notes set note = 'x'`).rejects.toThrow();
    await expect(sql`delete from allocation_notes`).rejects.toThrow();
    await expect(sql`truncate allocation_notes`).rejects.toThrow();
  });

  it("lässt sich in einem abgeschlossenen Jahr ergänzen", async () => {
    const id = await umsatz();
    await buchen(id);
    const [{ id: zuordnung }] = await sql<[{ id: string }]>`select id from allocations`;
    await sql`insert into year_closings (year) values (2026)`;
    await bank.saveAllocationNote(actor, zuordnung, "nachgetragen");
    expect((await zuordnungen(id))[0]!.note).toBe("nachgetragen");
  });

  it("nimmt je Teil einer Aufteilung eine eigene Notiz", async () => {
    const id = await umsatz();
    await bank.allocateSplit(actor, {
      transactionId: id,
      parts: [
        { kind: "gebuehren", amount: -10_00, note: "Gebühr" },
        { kind: "privat", amount: -80_00 },
      ],
    });
    expect((await zuordnungen(id)).map((a) => [a.kind, a.note]).sort()).toEqual([
      ["gebuehren", "Gebühr"],
      ["privat", null],
    ]);
  });

  it("zeigt sie an einer aufgehobenen Zuordnung weiter, auch in der Gegenbuchung, aber ändert sie nicht mehr", async () => {
    const id = await umsatz();
    await buchen(id, "Irrtum");
    const [{ id: zuordnung }] = await sql<[{ id: string }]>`select id from allocations`;
    await bank.reverseAllocation(actor, zuordnung, "2026-10-07");

    expect((await zuordnungen(id))[0]).toMatchObject({ reversed: true, note: "Irrtum" });
    await expect(bank.saveAllocationNote(actor, zuordnung, "neu")).rejects.toThrow(/aufgehoben/);
    const [{ id: gegenzeile }] = await sql<[{ id: string }]>`select id from allocations where reverses_id is not null`;
    await expect(bank.saveAllocationNote(actor, gegenzeile, "neu")).rejects.toThrow(/direkt gebuchte/);
    expect(await datevText()).toEqual([expect.stringContaining("· Irrtum"), expect.stringContaining("· Irrtum")]);
    expect((await zuordnungenCsv()).match(/;Irrtum/g)).toHaveLength(2);
  });

  it("hält beim Geldtransit die Notiz am gewählten Umsatz fest, mit dem Benutzer", async () => {
    const [eigen, zweit] = [KONTO, ZWEITKONTO].map((iban) => iban.replaceAll(" ", ""));
    await bank.importStatement(actor, dkbCsv([["07.10.26", "Eigenes Konto", "-90,00"]], KONTO, zweit), null);
    await bank.importStatement(actor, dkbCsv([["07.10.26", "Eigenes Konto", "90,00"]], ZWEITKONTO, eigen), null);
    const [aus, ein] = await sql<{ id: string }[]>`select id from bank_transactions order by amount`;

    await bank.allocateTransfer(actor, { transactionId: aus!.id, counterpartId: ein!.id, note: "Rücklage" });

    expect((await zuordnungen(aus!.id))[0]!.note).toBe("Rücklage");
    expect((await zuordnungen(ein!.id))[0]!.note).toBeNull();
    expect(await sql`select created_by from allocation_notes`).toEqual([{ created_by: actor }]);
  });

  it("lehnt eine zu lange Notiz und eine Notiz an einer Kursdifferenz ab", async () => {
    const id = await umsatz();
    await buchen(id);
    const [{ id: zuordnung }] = await sql<[{ id: string }]>`select id from allocations`;
    await expect(bank.saveAllocationNote(actor, zuordnung, "x".repeat(201))).rejects.toThrow(/200 Zeichen/);
    expect(bank.allocationSchema.safeParse({ kind: "gebuehren", transactionId: id, amount: -90_00, note: "x".repeat(201) }).success).toBe(false);

    await firma("SKR03", "ist");
    const zweiter = await umsatz();
    await buchen(zweiter);
    await sql`set session_replication_role = replica`;
    await sql`update allocations set kind = 'kursdifferenz'`;
    await sql`set session_replication_role = origin`;
    const [{ id: differenz }] = await sql<[{ id: string }]>`select id from allocations`;
    await expect(bank.saveAllocationNote(actor, differenz, "x")).rejects.toThrow(/direkt gebuchte/);
  });
});
