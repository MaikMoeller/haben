import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Kontenkollisionen in der Integritätsprüfung (Postgres, #787)", () => {
  let sql: postgres.Sql;
  let integrity: typeof import("./integrity.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    integrity = await import("./integrity.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate own_accounts cascade`;
  });

  it.each([
    { kontenrahmen: "SKR03", account: "4920", archived: false },
    { kontenrahmen: "SKR04", account: "6805", archived: true },
  ])("meldet das inzwischen reservierte $kontenrahmen-Konto $account (archiviert: $archived)", async ({ kontenrahmen, account, archived }) => {
    // Bestand nach einer Programmerweiterung: Die Nummer war beim Anlegen noch frei. Keine Trigger werden abgeschaltet.
    await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, archived_at, created_by)
      values (${kontenrahmen}, ${account}, 'Eigene Software', 'software', ${archived ? "2026-01-01T00:00:00Z" : null}, 'test-user')`;
    const before = await sql`select * from own_accounts`;
    const head = await integrity.chainHead();

    const report = await integrity.checkIntegrity();

    expect(report.accountCollisions).toEqual([{ kontenrahmen, account, name: "Eigene Software", hinzurechnung: null }]);
    // Eine Kontenkollision bedeutet weder Manipulation noch gebrochene Siegel. Die Prüfung schreibt nichts um.
    expect(report.problems).toEqual([]);
    expect(report.abgleich.abweichungen).toEqual([]);
    expect(await integrity.chainHead()).toEqual(head);
    expect(await sql`select * from own_accounts`).toEqual(before);
    expect(await sql`select id from journal_entries`).toEqual([]);
  });

  it("meldet eine gesperrte Nummer, die wie das Konto der Elternkategorie zählt, nur unter einer anderen Elternkategorie (#2363)", async () => {
    // 4810/6498 „Mietleasing … technische Anlagen und Maschinen“: unter Leasing für Geräte frei, unter Software belegt
    await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values ('SKR03', '4810', 'Leasing Maschinen', 'geraeteLeasing', 'test-user'), ('SKR04', '6498', 'Leasing Maschinen', 'software', 'test-user')`;
    expect((await integrity.checkIntegrity()).accountCollisions).toEqual([
      {
        kontenrahmen: "SKR04",
        account: "6498",
        name: "Leasing Maschinen",
        hinzurechnung: expect.objectContaining({ gruppe: expect.stringMatching(/beweglicher/) }),
      },
    ]);
  });

  it("meldet ein vorhandenes Unterkonto der Hinzurechnung unter einer Kategorie außerhalb der Gruppe mit Kategorie und Gruppe (#1348)", async () => {
    // Beim Anlegen war 4571 noch frei; nach dem Kontenrahmen gehört es zu 4570 „Mietleasing Kfz“. Unter „Kfz: Leasing“ passt es, ebenso
    // 6551 (Garagenmiete) unter „Miete“, dieselbe Gruppe, auch wenn E-Bilanz-Position und Kostenart abweichen.
    await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values ('SKR03', '4571', 'Leasing Transporter', 'kfzBetrieb', 'test-user'), ('SKR03', '4572', 'Leasing Pkw', 'kfzLeasing', 'test-user'),
        ('SKR04', '6551', 'Garage Lager', 'miete', 'test-user')`;
    expect((await integrity.checkIntegrity()).accountCollisions).toEqual([
      {
        kontenrahmen: "SKR03",
        account: "4571",
        name: "Leasing Transporter",
        hinzurechnung: { gruppe: "Miete, Pacht und Leasing beweglicher Wirtschaftsgüter (§ 8 Nr. 1 d)", kategorie: "Kfz: Laden, Tanken, Wartung (4530)" },
      },
    ]);
  });

  it("meldet ein eigenes Konto auf der Nummer der späteren Kategorie Entsorgung, auch unter Betriebsbedarf (#3301)", async () => {
    // Vor #3301 waren 4969 und 6859 frei und unter Sonstiger Betriebsbedarf bzw. Sonstiger Aufwand erlaubt
    await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values ('SKR03', '4969', 'Entsorgung', 'betriebsbedarf', 'test-user'), ('SKR04', '6859', 'Müllabfuhr', 'sonstiges', 'test-user')`;
    expect((await integrity.checkIntegrity()).accountCollisions).toEqual([
      { kontenrahmen: "SKR03", account: "4969", name: "Entsorgung", hinzurechnung: null },
      { kontenrahmen: "SKR04", account: "6859", name: "Müllabfuhr", hinzurechnung: null },
    ]);
  });

  it("meldet keine freien eigenen Konten und auch keinen leeren Bestand als Kollision", async () => {
    expect((await integrity.checkIntegrity()).accountCollisions).toEqual([]);
    await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values ('SKR03', '4999', 'Software 03', 'software', 'test-user'), ('SKR04', '6999', 'Software 04', 'software', 'test-user')`;
    expect((await integrity.checkIntegrity()).accountCollisions).toEqual([]);
  });
});
