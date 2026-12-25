import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Abbuchung der Minijob-Zentrale in der Liste: „Vorschlag“ ohne Markierfeld, nur bis zum offenen Betrag */

vi.mock("../lohn/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lohn/index.ts")>()),
  lohnverbindlichkeitSaldo: vi.fn(async () => 100_00),
}));

function dkbCsv(rows: [date: string, name: string, purpose: string, amount: string][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map(([date, name, purpose, amount]) =>
      [date, date, "Gebucht", "Testfirma", name, purpose, "Ausgang", "", amount, "", "", ""].map((c) => `"${c}"`).join(";"),
    )
    .join("\n");
  return { bytes: new TextEncoder().encode(`﻿${header}${columns}${body}\n`), filename: "auszug.csv" };
}

describe.skipIf(!testDatabaseUrl)("Minijob-Zentrale in der Umsatzliste (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function hinweise() {
    const konten = await bank.listAccounts();
    const rows = await bank.listTransactions(
      konten.map((k) => k.id),
      "offen",
      "",
    );
    const { mitHinweisen } = await import("./umsatzauswahl.ts");
    return mitHinweisen(rows, await bank.openItems(), await bank.ownAccounts(), konten);
  }

  it.each([
    ["SKR03", "1742"],
    ["SKR04", "3740"],
  ])("zeigt „Vorschlag“ ohne Bestätigung, nur bis zum offenen Betrag (%s)", async (kontenrahmen, konto) => {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   kleinunternehmer, datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, 'soll', 'gmbh', false, '29098', '55003')`;
    await bank.importStatement(
      actor,
      dkbCsv([
        ["13.10.26", "Knappschaft-Bahn-See", "Beitrag 10/2026", "-100,00"],
        ["14.10.26", "Knappschaft-Bahn-See", "Ein Cent zu viel", "-100,01"],
        ["15.10.26", "Muster GmbH", "Gleicher Betrag", "-100,00"],
      ]),
      null,
    );
    const rows = await hinweise();
    const je = (purpose: string) => rows.find((r) => r.purpose === purpose);
    expect(je("Beitrag 10/2026")).toMatchObject({ hint: "vorschlag", bestaetigung: null });
    expect(je("Ein Cent zu viel")?.hint).toBe("belegFehlt");
    expect(je("Gleicher Betrag")?.hint).toBe("belegFehlt");
    const detail = await bank.transactionDetail(je("Beitrag 10/2026")!.id);
    expect(detail?.direct?.kind).toBe("sozialversicherung");
    const { lohnverbindlichkeitSaldo } = await import("../lohn/index.ts");
    expect(lohnverbindlichkeitSaldo).toHaveBeenLastCalledWith(expect.anything(), konto, kontenrahmen);

    // Teilweise zugeordnet: Der Rest läge unter dem offenen Betrag, ist aber nicht mehr die ganze Abbuchung
    const id = je("Beitrag 10/2026")!.id;
    await bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -1_00 });
    expect((await hinweise()).find((r) => r.id === id)?.hint).toBe("teilweise");
    expect((await bank.transactionDetail(id))?.direct).toBeNull();
  });
});
