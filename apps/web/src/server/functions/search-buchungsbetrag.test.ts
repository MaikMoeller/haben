import { computeInvoiceTotals, documentPosting, invoicePaymentPosting, type Kontenrahmen, type PostingLine, steuer13bUmbuchung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

/** Schnellsuche nach dem Betrag einer Buchung: Sie findet, was der Treffer anzeigt (buchungsbetrag) */
describe.skipIf(!testDatabaseUrl)("Schnellsuche: Betrag einer Buchung (Postgres)", () => {
  let search: typeof import("./search-query.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    search = await import("./search-query.ts");
  }, 30_000);

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, company cascade`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const netto = computeInvoiceTotals([{ quantity: 1000, unitPrice: 145_084, taxRate: 1900 }]);
  const paragraf13b = (rahmen: Kontenrahmen, abzug: boolean, privat: number, geparkt: boolean) =>
    documentPosting({ ...netto, gross: netto.net }, "software", rahmen, "einzelunternehmen", "bank", abzug, undefined, privat, "eu", false, geparkt);

  const faelle: [string, (rahmen: Kontenrahmen) => PostingLine[], number, string][] = [
    ["Zahlung bei Ist", (rahmen) => invoicePaymentPosting(netto, netto.gross, rahmen, "ist"), 172_650, "1.726,50"],
    ["§ 13b", (rahmen) => paragraf13b(rahmen, true, 0, false), 145_084, "1.450,84"],
    ["§ 13b geparkt", (rahmen) => paragraf13b(rahmen, true, 0, true), 145_084, "1.450,84"],
    ["§ 13b geparkt ohne Abzug", (rahmen) => paragraf13b(rahmen, false, 0, true), 145_084, "1.450,84"],
    ["§ 13b geparkt mit Privatanteil", (rahmen) => paragraf13b(rahmen, true, 20, true), 145_084, "1.450,84"],
    // Ausgeführt: Die geparkte Steuer wird fällig, die Buchung besteht nur aus Steuer
    ["§ 13b fällig ohne Abzug", (rahmen) => steuer13bUmbuchung({ base: 145_084, tax: 27_566, abziehbar: 0 }, rahmen), 27_566, "275,66"],
    ["§ 13b fällig mit Abzug, über die Steuer", (rahmen) => steuer13bUmbuchung({ base: 145_084, tax: 27_566, abziehbar: 27_566 }, rahmen), 55_132, "275,66"],
  ];

  it.each(faelle.flatMap((fall) => (["SKR03", "SKR04"] as const).map((rahmen) => [rahmen, ...fall] as const)))(
    "%s: %s findet die Buchung über ihren Betrag",
    async (rahmen, name, zeilen, betrag, eingabe) => {
      await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', ${rahmen})`;
      await sql.begin(async (t) => {
        const [e] = await t`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
          values ('2026-11-21', ${name}, 'manuell', gen_random_uuid(), ${rahmen}) returning id`;
        for (const z of zeilen(rahmen))
          await t`insert into journal_lines (entry_id, account, debit, credit, tax_code) values (${e!.id}, ${z.account}, ${z.debit}, ${z.credit}, ${z.taxCode ?? null})`;
        await t`update journal_entries set locked_at = now() where id = ${e!.id}`;
      });
      const { hits } = (await search.runCommandPaletteSearch(eingabe, "inhaber")).bookings;
      expect(hits.map((b) => [b.description, b.amount])).toEqual([[name, betrag]]);
    },
  );
});
