import { expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

it.skipIf(!testDatabaseUrl)(
  "markiert ein Jahr mit Papierkram-API und Jahres-ZIP als ungeprüft und behält die Herkunft",
  async () => {
    const sql = await setupTestDb();
    try {
      await sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'papierkram-abgleich-test', true)`;
        const [api, zip] = await tx`insert into lexoffice_imports (source, status, progress)
        values ('papierkram', 'fertig', '{}'), ('papierkram-export', 'fertig', '{}') returning id, source`;
        await tx`insert into lexoffice_vouchers (import_id, source, lexoffice_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
        values
          (${api!.id}, ${api!.source}, 'papierkram/testfirma/invoice/41', 'invoice', 'einnahme', '1001', '2025-11-10', 'open',
           10000, 1900, 11900, '[{"rate":1900,"net":10000,"tax":1900}]', '[]', '{}'),
          (${zip!.id}, ${zip!.source}, 'papierkram-export/invoice/1001', 'invoice', 'einnahme', '1001', '2025-11-10', 'open',
           10000, 1900, 11900, '[{"rate":1900,"net":10000,"tax":1900}]', '[]', '{}'),
          (${zip!.id}, ${zip!.source}, 'papierkram-export/invoice/1002', 'invoice', 'einnahme', '1002', '2026-01-05', 'open',
           10000, 1900, 11900, '[{"rate":1900,"net":10000,"tax":1900}]', '[]', '{}')`;
      });

      const { reconciliation } = await import("./umzug-abgleich.ts");
      const { years } = await reconciliation();
      const mixed = years.find((year) => year.year === 2025);
      const zipOnly = years.find((year) => year.year === 2026);
      const label = "Papierkram-Importwege abgeglichen";
      expect(mixed).toMatchObject({
        ready: false,
        belegzahl: 2,
        einnahmen: { gross: 23800 },
        checks: expect.arrayContaining([expect.objectContaining({ ok: false, label, detail: expect.stringContaining("doppelt") })]),
      });
      expect(zipOnly).toMatchObject({ belegzahl: 1, einnahmen: { gross: 11900 } });
      expect(zipOnly?.checks.map((check) => check.label)).not.toContain(label);
      for (const year of [mixed, zipOnly]) {
        expect(year?.checks).toEqual(expect.arrayContaining([expect.objectContaining({ ok: true, label: "Belege und Rechnungen übernommen" })]));
        expect(year?.checks.map((check) => check.label)).not.toContain("Belege und Rechnungen per API abgerufen");
      }
    } finally {
      await sql.end();
    }
  },
  30_000,
);

it.skipIf(!testDatabaseUrl)(
  "sperrt den Ist-Monatsabgleich weiterhin bei JSON-Einnahmen ohne belegte Einzelzahlungen",
  async () => {
    const sql = await setupTestDb();
    try {
      await sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'papierkram-abgleich-test', true)`;
        await tx`insert into company (id, versteuerung) values (1, 'ist') on conflict (id) do update set versteuerung = excluded.versteuerung`;
        const [run] = await tx`insert into lexoffice_imports (source, status, progress) values ('import', 'fertig', '{}') returning id`;
        await tx`insert into lexoffice_vouchers (import_id, source, lexoffice_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
        values (${run!.id}, 'import', 'import/json/42', 'invoice', 'einnahme', '42', '2023-11-10', 'paid', 10000, 1900, 11900,
         '[{"rate":1900,"net":10000,"tax":1900}]', '[]', '{}')`;
      });
      const { reconciliation } = await import("./umzug-abgleich.ts");
      const year = (await reconciliation()).years.find((item) => item.year === 2023);
      expect(year?.vatIssue).toMatch(/Zahlungshistorie unvollständig/);
      expect(year?.vat).toEqual([]);
    } finally {
      await sql.end();
    }
  },
  30_000,
);
