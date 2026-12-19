import { addDays, wirtschaftsjahr, wirtschaftsjahrZu } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { pruefwertV1 } from "./test-pruefwert.ts";

/*
 * Jahresgrenze der Datenbank (Refs #701). Vier Funktionen rechnen mit dem Jahr eines Datums: die Sperre abgeschlossener
 * Jahre und ihr Prüfwert (haben_check_year_open, haben_year_digest), die Sperre für den Abgang gebuchter Anlagen
 * (haben_reject_booked_asset) und das Siegel der AfA (haben_doc_asset_depreciations_2). Bis 0491 bauten sie das Kalenderjahr fest ein;
 * seitdem folgen sie company.wirtschaftsjahr_beginn. Die Tests halten fest, was bei Kalenderjahr am 31.12. und am 01.01.
 * gilt, und dasselbe bei Beginn Oktober am 30.09. und am 01.10.
 */
describe.skipIf(!testDatabaseUrl)("Jahresgrenze der Datenbank (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const KONTEN = {
    SKR03: { bank: "1200", erloes: "8400", afa: "4830", edv: "0650" },
    SKR04: { bank: "1800", erloes: "4400", afa: "6220", edv: "0670" },
  } as const;
  type Kontenrahmen = keyof typeof KONTEN;

  type Rechtsform = "gmbh" | "einzelunternehmen";

  async function firma(kontenrahmen: Kontenrahmen, versteuerung: "ist" | "soll", rechtsform: Rechtsform = "gmbh", beginn = 1) {
    // year_closings ist nur anhängbar; leeren geht an den Triggern vorbei
    await leeren(
      sql,
    )`truncate journal_lines, journal_entries, asset_depreciations, assets, leased_vehicle_years, leased_vehicles, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, ${rechtsform}, ${beginn})`;
  }

  /** Festgeschriebene Buchung an einem Tag, wie sie Haben anlegt: Kopf und Zeilen in einer Transaktion */
  async function buchung(kontenrahmen: Kontenrahmen, date: string, id: string = crypto.randomUUID()) {
    const k = KONTEN[kontenrahmen];
    const betrag = 11900;
    return sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (id, date, description, source_type, source_id, kontenrahmen)
        values (${id}, ${date}, ${`Erlös ${date}`}, 'document', gen_random_uuid(), ${kontenrahmen}) returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit)
        values (${e!.id}, ${k.bank}, ${betrag}, 0), (${e!.id}, ${k.erloes}, 0, ${betrag})`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
      return e!.id as string;
    });
  }

  const abschliessen = (year: number) => sql`insert into year_closings (year) values (${year})`;

  const abschluss = async (year: number) =>
    (await sql<{ entries: number; digest: string }[]>`select entries, digest from year_closings where year = ${year}`)[0]!;

  const jetzt = async (year: number) => (await sql<{ entries: number; digest: string }[]>`select entries, digest from haben_year_digest(${year})`)[0]!;

  describe.each([
    ["SKR03", "ist", "gmbh", 1],
    ["SKR04", "soll", "gmbh", 2],
    ["SKR03", "soll", "einzelunternehmen", 3],
  ] as const)("%s, %s, %s", (kontenrahmen, versteuerung, rechtsform, fall) => {
    it("schließt mit 2026 genau die Buchungen vom 01.01. bis 31.12.2026 ein, mit dem Prüfwert der Siegeldokumente", async () => {
      await firma(kontenrahmen, versteuerung, rechtsform);
      // Zwei Buchungen am selben Tag, die ID mit „f“ zuerst angelegt: Die Reihenfolge Datum, ID ist so sicher geprüft.
      // Je Fall eigene IDs, weil leeren die Siegel der Fälle davor stehen lässt
      await buchung(kontenrahmen, "2026-06-15", `ffffffff-0000-4000-8000-00000000000${fall}`);
      await buchung(kontenrahmen, "2026-06-15", `00000000-0000-4000-8000-00000000000${fall}`);
      for (const date of ["2025-12-31", "2026-01-01", "2026-12-31", "2027-01-01"]) await buchung(kontenrahmen, date);
      const vorher = await pruefwertV1(sql, "2026-01-01", "2027-01-01");
      await abschliessen(2026);
      expect(vorher.entries).toBe(4);
      expect(await abschluss(2026)).toEqual(vorher);
      expect(await jetzt(2026)).toEqual(vorher);
    });

    it("sperrt nach dem Abschluss 2026 den 01.01. und den 31.12.2026, nicht den 31.12.2025 und nicht den 01.01.2027", async () => {
      await firma(kontenrahmen, versteuerung, rechtsform);
      await buchung(kontenrahmen, "2026-03-01");
      await abschliessen(2026);
      for (const date of ["2026-01-01", "2026-12-31"]) {
        await expect(buchung(kontenrahmen, date)).rejects.toThrow("Das Jahr 2026 ist abgeschlossen");
      }
      for (const date of ["2025-12-31", "2027-01-01"]) await buchung(kontenrahmen, date);
      expect(await jetzt(2026)).toEqual(await abschluss(2026));
    });
  });

  describe("Anlagen mit gebuchter AfA 2026", () => {
    /*
     * Befunde zu genau dieser Anlage und ihrer AfA. firma() leert die Tabellen an den Triggern vorbei; Siegel und
     * Audit-Log der Fälle davor melden sich deshalb auch, gehören aber nicht zu dem, was hier geprüft wird.
     */
    const problems = async (ids: string[], tx: postgres.Sql | postgres.TransactionSql = sql) =>
      (await tx<{ tabelle: string; zeile: string | null; befund: string }[]>`select tabelle, zeile, befund from haben_integrity_problems()`).filter(
        (p) => p.zeile !== null && ids.includes(p.zeile),
      );

    /** Anlage mit gebuchter AfA für das Wirtschaftsjahr 2026, das bei Beginn Oktober am 30.09.2026 endet */
    async function gebuchteAnlage(abgang: string | null = null, beginn = 1) {
      await firma("SKR03", "ist", "gmbh", beginn);
      const afaTag = beginn === 1 ? "2026-12-31" : "2026-09-30";
      const [a] = await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, disposal_date)
        values ('Laptop', 'edv', 'linear', '0650', '2026-01-05', 150000, 36, ${abgang}) returning id`;
      const entry = await sql.begin(async (tx) => {
        const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
          values (${afaTag}, 'AfA', 'asset', ${a!.id}, 'SKR03') returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '4830', 50000, 0), (${e!.id}, '0650', 0, 50000)`;
        await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
        return e!.id as string;
      });
      const [afa] = await sql`insert into asset_depreciations (asset_id, year, depreciation, entry_id)
        values (${a!.id}, 2026, 50000, ${entry}) returning id`;
      return { id: a!.id as string, afa: afa!.id as string };
    }

    it("lehnt den Abgang am 31.12.2026 ab und lässt den 01.01.2027 zu", async () => {
      const { id, afa } = await gebuchteAnlage();
      await expect(sql`update assets set disposal_date = '2026-12-31' where id = ${id}`).rejects.toThrow("Der Abgang geht nur in ein Jahr nach 2026");
      await sql`update assets set disposal_date = '2027-01-01' where id = ${id}`;
      expect(await problems([id, afa])).toEqual([]);
    });

    it("hält einen Abgang am 31.12.2026 fest und lässt einen am 01.01.2027 verschieben", async () => {
      const fest = await gebuchteAnlage("2026-12-31");
      for (const neu of ["2027-01-01", null]) {
        await expect(sql`update assets set disposal_date = ${neu} where id = ${fest.id}`).rejects.toThrow("Der Abgang geht nur in ein Jahr nach 2026");
      }
      const offen = await gebuchteAnlage("2027-01-01");
      await sql`update assets set disposal_date = '2027-06-30' where id = ${offen.id}`;
      expect(await problems([offen.id, offen.afa])).toEqual([]);
    });

    it("nimmt einen Abgang am 31.12.2026 ins Siegel der AfA 2026 auf, einen am 01.01.2027 nicht", async () => {
      const { id, afa } = await gebuchteAnlage();
      const nachAenderung = (date: string) =>
        sql
          .begin(async (tx) => {
            // Wie ein Betreiber mit vollem Zugriff: Trigger abgeschaltet, danach zurückgerollt
            await tx`set local session_replication_role = replica`;
            await tx`update assets set disposal_date = ${date} where id = ${id}`;
            await tx`set local session_replication_role = origin`;
            const found = await problems([id, afa], tx);
            throw Object.assign(new Error("rollback"), { found });
          })
          .catch((error: Error & { found?: unknown }) => {
            if (!error.found) throw error;
            return error.found;
          });
      expect(await nachAenderung("2027-01-01")).toEqual([]);
      expect(await nachAenderung("2026-12-31")).toEqual([{ tabelle: "asset_depreciations", zeile: afa, befund: "Tabellen weichen vom Dokument ab" }]);
    });

    it("folgt bei Beginn Oktober dem Wirtschaftsjahr: Abgang am 30.09.2026 fest und im Siegel, am 01.10.2026 offen", async () => {
      const neu = await gebuchteAnlage(null, 10);
      await expect(sql`update assets set disposal_date = '2026-09-30' where id = ${neu.id}`).rejects.toThrow("Der Abgang geht nur in ein Jahr nach 2026");
      const offen = await gebuchteAnlage("2026-10-01", 10);
      await sql`update assets set disposal_date = '2027-03-31' where id = ${offen.id}`;
      expect(await problems([offen.id, offen.afa])).toEqual([]);
      const fest = await gebuchteAnlage("2026-09-30", 10);
      await expect(sql`update assets set disposal_date = null where id = ${fest.id}`).rejects.toThrow("Der Abgang geht nur in ein Jahr nach 2026");
      // Siegel der AfA mit dem Abgang am 30.09.: an der Sperre vorbei auf den 01.10. verschoben, meldet die Prüfung es
      const befund = await sql
        .begin(async (tx) => {
          await tx`set local session_replication_role = replica`;
          await tx`update assets set disposal_date = '2026-10-01' where id = ${fest.id}`;
          await tx`set local session_replication_role = origin`;
          throw Object.assign(new Error("rollback"), { found: await problems([fest.id, fest.afa], tx) });
        })
        .catch((error: Error & { found?: unknown }) => {
          if (!error.found) throw error;
          return error.found;
        });
      expect(befund).toEqual([{ tabelle: "asset_depreciations", zeile: fest.afa, befund: "Tabellen weichen vom Dokument ab" }]);
    });
  });

  describe("Gemietetes oder geleastes Fahrzeug mit gebuchter Privatnutzung 2026 (#2880)", () => {
    /** Fahrzeug mit gebuchter Privatnutzung für das Jahr 2026; bei Beginn Oktober endet es am 30.09.2026 */
    async function gebuchtesFahrzeug(ende: string | null, beginn: number) {
      await firma("SKR03", "ist", "einzelunternehmen", beginn);
      const buchungstag = beginn === 1 ? "2026-12-31" : "2026-09-30";
      const [v] = await sql`insert into leased_vehicles (name, list_price, drive, rate, vat, lease_start, lease_end)
        values ('Kombi', 4000000, 'verbrenner', 100, true, '2025-03-01', ${ende}) returning id`;
      const entry = await buchung("SKR03", buchungstag);
      await sql`insert into leased_vehicle_years (vehicle_id, year, private_use, private_use_vat, entry_id)
        values (${v!.id}, 2026, 480000, 0, ${entry})`;
      return v!.id as string;
    }

    it.each([
      [1, "2026-12-31", "2027-01-01"],
      [10, "2026-09-30", "2026-10-01"],
    ])("Beginn %i: Ende am %s gesperrt, am %s offen", async (beginn, gesperrt, offen) => {
      const id = await gebuchtesFahrzeug(null, beginn);
      await expect(sql`update leased_vehicles set lease_end = ${gesperrt} where id = ${id}`).rejects.toThrow("das Ende geht nur in ein späteres Jahr");
      await sql`update leased_vehicles set lease_end = ${offen} where id = ${id}`;
      // Ein Ende im offenen Jahr lässt sich weiter verschieben, eines im gebuchten nicht
      await sql`update leased_vehicles set lease_end = '2027-08-31' where id = ${id}`;
      const fest = await gebuchtesFahrzeug(gesperrt, beginn);
      await expect(sql`update leased_vehicles set lease_end = null where id = ${fest}`).rejects.toThrow("das Ende geht nur in ein späteres Jahr");
    });
  });

  /*
   * Testfirma mit Wirtschaftsjahr 01.10. bis 30.09. (§ 4a Abs. 1 Satz 2 Nr. 2 EStG, § 7 Abs. 4 KStG): Das Jahr 2026 ist das
   * Wirtschaftsjahr, das am 30.09.2026 endet (§ 7 Abs. 4 Satz 2 KStG). Sperre und Prüfwert folgen ihm.
   */
  describe.each([
    ["SKR03", "ist", 4],
    ["SKR04", "soll", 5],
  ] as const)("Wirtschaftsjahr ab Oktober, %s, %s", (kontenrahmen, versteuerung, fall) => {
    it("schließt mit 2026 genau die Buchungen vom 01.10.2025 bis 30.09.2026 ein", async () => {
      await firma(kontenrahmen, versteuerung, "gmbh", 10);
      await buchung(kontenrahmen, "2026-06-15", `ffffffff-0000-4000-8000-00000000000${fall}`);
      await buchung(kontenrahmen, "2026-06-15", `00000000-0000-4000-8000-00000000000${fall}`);
      for (const date of ["2025-09-30", "2025-10-01", "2026-09-30", "2026-10-01"]) await buchung(kontenrahmen, date);
      const vorher = await pruefwertV1(sql, "2025-10-01", "2026-10-01");
      await abschliessen(2026);
      expect(vorher.entries).toBe(4);
      expect(await abschluss(2026)).toEqual(vorher);
      expect(await jetzt(2026)).toEqual(vorher);
    });

    it("sperrt nach dem Abschluss 2026 den 01.10.2025 und den 30.09.2026, nicht den 30.09.2025 und nicht den 01.10.2026", async () => {
      await firma(kontenrahmen, versteuerung, "gmbh", 10);
      await buchung(kontenrahmen, "2026-03-01");
      await abschliessen(2026);
      for (const date of ["2025-10-01", "2026-09-30"]) {
        await expect(buchung(kontenrahmen, date)).rejects.toThrow("Das Jahr 2026 ist abgeschlossen");
      }
      for (const date of ["2025-09-30", "2026-10-01", "2026-12-31"]) await buchung(kontenrahmen, date);
      expect(await jetzt(2026)).toEqual(await abschluss(2026));
    });
  });

  describe("Beginn des Wirtschaftsjahres", () => {
    it("lässt sich vor der ersten Buchung ändern, danach nicht mehr", async () => {
      await firma("SKR04", "ist");
      await sql`update company set wirtschaftsjahr_beginn = 10 where id = 1`;
      await sql`update company set wirtschaftsjahr_beginn = 7 where id = 1`;
      await buchung("SKR04", "2026-08-01");
      await expect(sql`update company set wirtschaftsjahr_beginn = 1 where id = 1`).rejects.toThrow(
        "Es gibt schon Buchungen oder einen Jahresabschluss. Der Beginn des Wirtschaftsjahres lässt sich nur vor der ersten Buchung festlegen.",
      );
      // Andere Firmendaten bleiben änderbar
      await sql`update company set name = 'Nordlicht Werft' where id = 1`;
      expect(await sql`select wirtschaftsjahr_beginn, name from company`).toEqual([{ wirtschaftsjahr_beginn: 7, name: "Nordlicht Werft" }]);
    });

    it("lässt Firmendaten, die erst nach Buchungen angelegt werden, nur mit dem Kalenderjahr zu", async () => {
      await firma("SKR03", "ist");
      await buchung("SKR03", "2026-08-01");
      await leeren(sql)`truncate company`;
      const anlegen = (beginn: number) =>
        sql`insert into company (id, name, kontenrahmen, versteuerung, wirtschaftsjahr_beginn) values (1, 'Nordlicht', 'SKR03', 'ist', ${beginn})`;
      await expect(anlegen(10)).rejects.toThrow("Der Beginn des Wirtschaftsjahres lässt sich nur vor der ersten Buchung festlegen.");
      await anlegen(1);
    });

    it("lässt sich nach einem Jahresabschluss ohne Buchungen nicht mehr ändern", async () => {
      await firma("SKR03", "ist");
      await abschliessen(2025);
      await expect(sql`update company set wirtschaftsjahr_beginn = 10 where id = 1`).rejects.toThrow(
        "Der Beginn des Wirtschaftsjahres lässt sich nur vor der ersten Buchung festlegen.",
      );
    });

    it("nimmt nur die Monate 1 bis 12", async () => {
      await firma("SKR03", "soll");
      for (const monat of [0, 13]) {
        await expect(sql`update company set wirtschaftsjahr_beginn = ${monat} where id = 1`).rejects.toThrow("company_wirtschaftsjahr_beginn");
      }
    });
  });

  /*
   * Datenbank und packages/core rechnen dasselbe Jahr: für jeden Beginnmonat am Ersten des Monats, am Tag davor, am 29.02.
   * und am Jahresende, dazu die Grenzen der Wirtschaftsjahre 2028 und 2029.
   */
  it("rechnet für jeden Beginnmonat dasselbe Jahr wie packages/core", async () => {
    const abweichungen: string[] = [];
    for (let monat = 1; monat <= 12; monat++) {
      await firma("SKR03", "ist", "gmbh", monat);
      const ersterTag = `2028-${String(monat).padStart(2, "0")}-01`;
      const tage = [ersterTag, addDays(ersterTag, -1), "2028-02-29", "2028-12-31", "2029-01-01"];
      for (const datum of tage) {
        const [db] = await sql<{ jahr: number }[]>`select haben_wirtschaftsjahr(${datum}::date) as jahr`;
        const core = wirtschaftsjahrZu(datum, { beginnMonat: monat }).jahr;
        if (db!.jahr !== core) abweichungen.push(`Monat ${monat}, ${datum}: Datenbank ${db!.jahr}, core ${core}`);
      }
      for (const jahr of [2028, 2029]) {
        const [db] = await sql<{ von: string }[]>`select haben_wirtschaftsjahr_von(${jahr})::text as von`;
        const core = wirtschaftsjahr(jahr, { beginnMonat: monat })!.von;
        if (db!.von !== core) abweichungen.push(`Monat ${monat}, Jahr ${jahr}: Datenbank ab ${db!.von}, core ab ${core}`);
      }
    }
    expect(abweichungen).toEqual([]);
  });
});
