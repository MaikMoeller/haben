import { describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";
import { migrieren, migrationsDb } from "./test-migrationen.ts";

describe.skipIf(!testDatabaseUrl)("SV-Meldeportal nach Wechsel von B zu C vor dem Update (Postgres)", () => {
  it("nennt die Frist des festgeschriebenen Minijobs auch ohne weitere Mitarbeiter", async () => {
    await (await setupTestDb()).end();
    const sql = await migrationsDb();
    try {
      await migrieren(sql, "0507_lohn_stufe_c_bestand", { vorgriff: true });
      await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
        values (1, 'Nordlicht', 'Testweg 3', '28217', 'Bremen', 'test@example.com', '60/145/12345', 'HB', 'SKR04', 'soll', 'gmbh')`;
      const lohn = await import("../modules/lohn/index.ts");
      const id = await lohn.saveEmployee("test", null, {
        vorname: "Mia",
        nachname: "Aushilfe",
        strasse: "Lindenweg 1",
        plz: "28195",
        ort: "Bremen",
        geburtsdatum: "1990-01-01",
        eintritt: "2026-10-01",
        steuerId: "86095742719",
        steuerklasse: 1,
        art: "minijob",
        monatsgehalt: 52000,
        personengruppe: "109",
        beitragsgruppen: "6100",
        svNummer: "12120480m131",
      });
      const heute = "2026-10-21";
      await lohn.abrechnen("test", { year: 2026, month: 10, zahltag: "2026-10-28" });
      const [abrechnung] = await sql`select id from payslips`;
      await lohn.festschreiben("test", { id: abrechnung!.id }, heute);
      await sql`update employees set art='beschaeftigt', monatsgehalt=400000 where id=${id}`;
      await migrieren(sql);
      const sv = await import("../modules/sv-meldungen/index.ts");
      const liste = await sv.ausfuellliste(2026, 10, heute);
      expect(liste.beitragsnachweise).toMatchObject([{ gegenstand: "beitragsnachweis:2026-10:98000006" }]);
      const fristen = await sv.svFristen(heute, "2026-11-30");
      expect(fristen.filter((f) => f.id.startsWith("svbn-"))).toMatchObject([{ id: "svbn-2026-10-98000006", datum: "2026-10-25", erledigt: false }]);
    } finally {
      await sql.end();
    }
  }, 180_000);
});
