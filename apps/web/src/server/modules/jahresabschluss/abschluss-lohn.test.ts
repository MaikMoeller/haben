import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Jahresabschluss mit Lohn und Eröffnung (Postgres)", () => {
  let sql: postgres.Sql;
  let abschluss: typeof import("./abschluss.ts");
  let lohn: typeof import("../lohn/index.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  let employeeId: string;
  const actor = "abschluss-test";
  beforeAll(async () => {
    sql = await setupTestDb();
    abschluss = await import("./abschluss.ts");
    lohn = await import("../lohn/index.ts");
    manual = await import("../buchhaltung/manual.ts");
  }, 30000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate employees, payslips, journal_entries, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, rechtsform, kontenrahmen)
      values (1, 'Nordlicht Software GmbH', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10134', 'BY', 'gmbh', 'SKR04')`;
    const [e] = await sql`insert into employees (personalnummer, vorname, nachname, geburtsdatum, steuer_id, steuerklasse, art, monatsgehalt,
      krankenversicherung, statusfeststellung, eintritt, austritt)
      values (1, 'Max', 'Beispiel', '1985-03-27', '86095742719', 1, 'ggf', 10000, 'privat', 'versicherungsfrei', '2026-12-01', '2026-12-31') returning id`;
    employeeId = e!.id;
    await sql`update employees set strasse = 'Lindenweg 1', plz = '93047', ort = 'Regensburg' where id = ${employeeId}`;
  });

  async function fest(month: number, year = 2026) {
    await lohn.abrechnen(actor, { year, month, zahltag: `${year}-${String(month).padStart(2, "0")}-28` });
    const [p] = await sql`select id from payslips where employee_id = ${employeeId} and year = ${year} and month = ${month}`;
    await lohn.festschreiben(actor, { id: p!.id }, `${year}-12-31`);
    return p!.id as string;
  }

  it("sperrt fehlenden Lohn und Entwürfe, lässt den vollständigen Beschäftigungszeitraum zu", async () => {
    await sql`update employees set eintritt = '2026-11-01'`;
    await fest(11);
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*12/);
    await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*12/);
    const [p] = await sql`select id from payslips where employee_id = ${employeeId} and month = 12`;
    await lohn.festschreiben(actor, { id: p!.id }, "2026-12-31");
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("prüft bei Beginn Oktober die Monate des Wirtschaftsjahres 01.10.2025 bis 30.09.2026 (#2880)", async () => {
    await sql`update company set wirtschaftsjahr_beginn = 10`;
    await sql`update employees set eintritt = '2026-08-01', austritt = null`;
    await fest(8);
    const stand = await abschluss.jahresabschluss(2026, "2026-10-05");
    const text = stand.bilanzierend ? stand.issues.map((i) => i.text) : [];
    // September fehlt; Oktober bis Dezember 2026 gehören zum Wirtschaftsjahr 2027
    expect(text).toContain("Max Beispiel: Lohn 2025/26 fehlt oder ist noch nicht endgültig für Monat 09/2026.");
    await fest(9);
    expect(await abschluss.closeYear(actor, 2026, "2026-10-05")).toMatchObject({ intact: true });
  });

  it("lässt ein Storno ohne festgeschriebene Ersatzabrechnung nicht durch", async () => {
    await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
    const [p] = await sql`select id from payslips where employee_id = ${employeeId} and month = 12`;
    await lohn.festschreiben(actor, { id: p!.id }, "2026-12-31");
    const { entwurf } = await lohn.stornieren(actor, { id: p!.id, grund: "Gegenprobe" }, "2027-01-05");
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*12/);
    await lohn.festschreiben(actor, { id: entwurf! }, "2027-01-05");
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it.each(["SKR03", "SKR04"] as const)("%s: sperrt festgeschriebenen Lohn aus dem Altbestand bis zur Nachbuchung", async (kontenrahmen) => {
    await sql`update company set kontenrahmen = ${kontenrahmen}`;
    await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
    const [p] = await sql`select id from payslips where employee_id = ${employeeId} and month = 12`;
    // Altbestand vor der Lohnbuchung, wie in lohn/buchung.test.ts: festgeschrieben, aber noch ohne Journalbuchung.
    await sql`update payslips set locked_at = now(), pdf = '\\x00', sha256 = 'x' where id = ${p!.id}`;
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*12/);
    expect((await abschluss.jahresabschluss(2026, "2027-01-10")).issues).toContainEqual(
      expect.objectContaining({ tone: "fehler", text: expect.stringMatching(/Lohn 2026.*12/) }),
    );
    expect(await sql`select * from year_closings`).toEqual([]);
    await lohn.nachbuchen(actor, p!.id);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("nennt Teilmonate nur als Hinweis und ignoriert Beschäftigung vollständig außerhalb des Jahres", async () => {
    await sql`update employees set eintritt = '2026-12-16', austritt = '2026-12-18'`;
    await sql`insert into employees (personalnummer, vorname, nachname, geburtsdatum, steuerklasse, art, monatsgehalt, eintritt, austritt)
      values (2, 'Erika', 'Vorjahr', '1980-04-12', 1, 'ggf', 10000, '2025-01-01', '2025-12-31'),
             (3, 'Max', 'Folgejahr', '1980-04-12', 1, 'ggf', 10000, '2027-01-01', null)`;
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Max Beispiel: Lohn 2026.*12/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("prüft eine gleichzeitig geänderte Beschäftigungszeit erst nach deren Commit", async () => {
    await sql`update employees set eintritt = '2026-11-01'`;
    await fest(11);
    await sql`update employees set eintritt = '2027-01-01', austritt = null`;
    const [database] = await sql<{ name: string }[]>`select current_database() as name`;
    const observer = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const changing = sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`update employees set eintritt = '2026-12-01' where id = ${employeeId}`;
      started();
      await gate;
    });
    await Promise.race([ready, changing]);
    const closing = abschluss.closeYear(actor, 2026, "2027-01-10").catch((error: unknown) => error);
    try {
      // Wartet auf die tatsächliche Datenbanksperre; keine zeitgesteuerte Annahme über die Reihenfolge.
      await vi.waitFor(async () => {
        const [r] = await observer`select count(*)::int as n from pg_stat_activity
          where datname = ${database!.name} and wait_event = 'advisory'`;
        expect(r!.n).toBeGreaterThan(0);
      });
    } finally {
      release();
      await changing;
      await observer.end();
    }
    expect(await closing).toBeInstanceOf(abschluss.AbschlussError);
    expect(String(await closing)).toMatch(/Lohn 2026.*12/);
  });

  it("setzt den Beginn je Person erst bei der ersten festgeschriebenen Abrechnung an", async () => {
    await sql`update employees set eintritt = '2026-10-01'`;
    await fest(12);
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Monat 10, 11.*extern/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("überträgt den Abrechnungsbeginn nicht auf eine andere Person", async () => {
    await fest(12);
    await sql`insert into employees (personalnummer, vorname, nachname, geburtsdatum, steuerklasse, art, monatsgehalt, eintritt, austritt)
      values (2, 'Erika', 'Extern', '1980-04-12', 1, 'ggf', 10000, '2026-11-01', '2026-12-31')`;
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Erika Extern.*11, 12.*extern/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("lässt einen Entwurf auch vor dem ersten festgeschriebenen Monat nicht durch", async () => {
    await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
    await sql`update employees set eintritt = '2027-01-01', austritt = null`;
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*12/);
  });

  // Entscheidung des Maintainers zu #2100: Ein Storno ohne Ersatz sperrt nur, solange Haben den Monat noch rechnen kann
  it("nennt ein Storno ohne Ersatz nach Änderung zu einem nicht unterstützten Fall nur als Hinweis", async () => {
    const id = await fest(12);
    await sql`update employees set steuerklasse = 6, eintritt = '2027-01-01', austritt = null`;
    expect((await lohn.stornieren(actor, { id }, "2027-01-05")).entwurf).toBeNull();
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Max Beispiel: Lohn 2026, Monat 12: storniert ohne Ersatz/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("nennt ein Storno ohne Ersatz nach korrigiertem Austritt nur als Hinweis", async () => {
    await sql`update employees set eintritt = '2026-11-01', austritt = null`;
    await fest(11);
    const id = await fest(12);
    // Der Austritt war schon Ende November: Dezember wird storniert, der neue Entwurf gelöscht
    const { entwurf } = await lohn.stornieren(actor, { id }, "2027-01-05");
    await sql`update employees set austritt = '2026-11-30'`;
    await lohn.entwurfLoeschen(actor, entwurf!);
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Lohn 2026, Monat 12: storniert ohne Ersatz.*nicht beschäftigt/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("sperrt ein Storno ohne Ersatz, solange Haben den Monat rechnen kann", async () => {
    await sql`update employees set eintritt = '2026-11-01', austritt = null`;
    await fest(11);
    const id = await fest(12);
    const { entwurf } = await lohn.stornieren(actor, { id }, "2027-01-05");
    await lohn.entwurfLoeschen(actor, entwurf!);
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026 fehlt oder ist noch nicht endgültig für Monat 12/);
  });

  it("setzt den Beginn nicht zurück, wenn die erste Abrechnung storniert wurde", async () => {
    await sql`update employees set eintritt = '2026-11-01'`;
    const id = await fest(11);
    const { entwurf } = await lohn.stornieren(actor, { id }, "2027-01-05");
    await lohn.entwurfLoeschen(actor, entwurf!);
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Monat 11, 12/);
  });

  it.each([
    ["Teilmonat", "update employees set austritt = '2026-12-18'"],
    ["Steuerklasse VI", "update employees set steuerklasse = 6"],
    ["Statusfeststellung", "update employees set statusfeststellung = 'versicherungspflichtig'"],
    ["Bundesland", "update company set bundesland = null"],
  ])("%s: verlangt nach dem Beginn nur tatsächlich abrechenbare Monate", async (_fall, update) => {
    await sql`update employees set eintritt = '2026-11-01'`;
    await fest(11);
    await sql.unsafe(update!);
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Lohn 2026.*12/) }]);
    expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
  });

  it("verwendet bei fehlenden Jahreswerten keine Werte aus einem anderen Jahr", async () => {
    await fest(12);
    await sql`update employees set austritt = null`;
    const stand = await abschluss.jahresabschluss(2099, "2100-01-10");
    expect(stand.issues).toHaveLength(12);
    expect(stand.issues).toEqual(expect.arrayContaining([expect.objectContaining({ tone: "hinweis", text: expect.stringMatching(/2099.*hinterlegt/) })]));
    expect(stand.issues?.every((i) => i.tone === "hinweis")).toBe(true);
    expect(await abschluss.closeYear(actor, 2099, "2100-01-10")).toMatchObject({ intact: true });
  });

  it("lässt vorhandene Abschlüsse bei später geänderten Mitarbeiterdaten unverändert", async () => {
    await fest(12);
    const vorher = await abschluss.closeYear(actor, 2026, "2027-01-10");
    await sql`update employees set eintritt = '2026-01-01', austritt = null, steuerklasse = 6`;
    const nachher = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(nachher.status).toEqual(vorher);
    expect(nachher.issues).toEqual([]);
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/bereits abgeschlossen/);
  });

  it.each(["SKR03", "SKR04"] as const)("%s: sperrt unvollständige Eröffnungsbestände auch am Server", async (kontenrahmen) => {
    await leeren(sql)`truncate employees cascade`;
    await sql`update company set kontenrahmen = ${kontenrahmen}`;
    await manual.createManualEntry(
      actor,
      {
        kind: "eroeffnung",
        date: "2026-01-01",
        description: "Unvollständiger Vortrag",
        lines: [
          { account: kontenrahmen === "SKR04" ? "1800" : "1200", debit: 2500000, credit: 0 },
          { account: "9000", debit: 0, credit: 2500000 },
        ],
      },
      "2027-01-10",
    );
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/9000.*nicht ausgeglichen/);
    expect((await abschluss.jahresabschluss(2026, "2027-01-10")).issues).toContainEqual(
      expect.objectContaining({ tone: "fehler", text: expect.stringContaining("9000") }),
    );
    expect(await sql`select * from year_closings`).toEqual([]);
  });

  it("behandelt Beschäftigungsmonate ohne jede bisherige Haben-Abrechnung als extern", async () => {
    await sql`update employees set eintritt = '2027-01-01', austritt = null`;
    const stand = await abschluss.jahresabschluss(2027, "2028-01-15");
    expect(stand.issues).toEqual([{ tone: "hinweis", text: expect.stringMatching(/Lohn 2027.*01, 02.*12.*extern/) }]);
    expect(await abschluss.closeYear(actor, 2027, "2028-01-15")).toMatchObject({ intact: true });
  });

  // Entscheidung des Maintainers zu #2100: Vermerk „kein Lohn in Haben“ je Person, etwa nach dem Wechsel zur Kanzlei
  describe("Vermerk „kein Lohn in Haben“", () => {
    it("hebt die Sperre für extern abgerechnete Monate auf und nennt den Vermerk", async () => {
      await sql`update employees set eintritt = '2026-10-01', austritt = null`;
      await fest(10);
      await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026.*11, 12/);
      await lohn.saveLohnVermerke(actor, employeeId, [{ von: "2026-11", bis: null, grund: "extern" }]);
      const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
      expect(stand.issues).toEqual([
        { tone: "hinweis", text: "Max Beispiel: Lohn 2026 für Monat 11, 12 laut Vermerk extern abgerechnet (ab November 2026); hier nicht geprüft." },
      ]);
      expect(await abschluss.closeYear(actor, 2026, "2027-01-10")).toMatchObject({ intact: true });
    });

    it("gilt nur für seine Monate und hebt ein Storno ohne Ersatz auf", async () => {
      await sql`update employees set eintritt = '2026-09-01', austritt = null`;
      await fest(9);
      const id = await fest(10);
      const { entwurf } = await lohn.stornieren(actor, { id }, "2027-01-05");
      await lohn.entwurfLoeschen(actor, entwurf!);
      await lohn.saveLohnVermerke(actor, employeeId, [{ von: "2026-10", bis: "2026-11", grund: "ruhend" }]);
      const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
      expect(stand.issues).toEqual([
        { tone: "fehler", text: "Max Beispiel: Lohn 2026 fehlt oder ist noch nicht endgültig für Monat 12." },
        { tone: "hinweis", text: "Max Beispiel: Lohn 2026 für Monat 10, 11 laut Vermerk ruhend, ohne Lohn (Oktober 2026 bis November 2026)." },
      ]);
    });

    it("lässt einen Entwurf im Monat des Vermerks nicht durch", async () => {
      await sql`update employees set eintritt = '2026-11-01', austritt = null`;
      await fest(11);
      await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
      await lohn.saveLohnVermerke(actor, employeeId, [{ von: "2026-12", bis: null, grund: "extern" }]);
      await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026 fehlt oder ist noch nicht endgültig für Monat 12/);
    });

    it("lässt eine festgeschriebene, ungebuchte Abrechnung im Monat des Vermerks nicht durch", async () => {
      await lohn.abrechnen(actor, { year: 2026, month: 12, zahltag: "2026-12-31" });
      const [p] = await sql`select id from payslips where employee_id = ${employeeId} and month = 12`;
      // Altbestand vor der Lohnbuchung wie oben: festgeschrieben, aber noch ohne Journalbuchung
      await sql`update payslips set locked_at = now(), pdf = '\\x00', sha256 = 'x' where id = ${p!.id}`;
      await lohn.saveLohnVermerke(actor, employeeId, [{ von: "2026-10", bis: "2026-12", grund: "ruhend" }]);
      await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/Lohn 2026 für Monat 12 ist festgeschrieben, aber noch nicht gebucht/);
    });

    it("weist Zeiträume ab, die sich in einem Monat berühren", async () => {
      await expect(
        lohn.saveLohnVermerke(actor, employeeId, [
          { von: "2026-03", bis: "2026-04", grund: "ruhend" },
          { von: "2026-04", bis: "2026-06", grund: "extern" },
        ]),
      ).rejects.toThrow(/überschneiden sich/);
    });

    it("nimmt nur geordnete Zeiträume ohne Überschneidung an und schreibt ins Änderungsprotokoll", async () => {
      await expect(lohn.saveLohnVermerke(actor, employeeId, [{ von: "2026-05", bis: "2026-04", grund: "ruhend" }])).rejects.toThrow(
        /Ende liegt vor dem Beginn/,
      );
      await expect(
        lohn.saveLohnVermerke(actor, employeeId, [
          { von: "2026-01", bis: null, grund: "extern" },
          { von: "2026-03", bis: "2026-04", grund: "ruhend" },
        ]),
      ).rejects.toThrow(/überschneiden sich/);
      await lohn.saveLohnVermerke(actor, employeeId, [
        { von: "2026-07", bis: null, grund: "extern" },
        { von: "2026-03", bis: "2026-04", grund: "ruhend" },
      ]);
      expect((await lohn.getEmployee(employeeId))?.lohnVermerke).toEqual([
        { von: "2026-03", bis: "2026-04", grund: "ruhend" },
        { von: "2026-07", bis: null, grund: "extern" },
      ]);
      const [log] = await sql`select actor, new_value -> 'lohn_vermerke' as vermerke from audit_log where table_name = 'employees' order by id desc limit 1`;
      expect(log).toMatchObject({ actor, vermerke: [{ von: "2026-03" }, { von: "2026-07" }] });
    });
  });

  it("sperrt auch ein Konto ohne Bilanz- oder GuV-Posten", async () => {
    await leeren(sql)`truncate employees cascade`;
    await manual.createManualEntry(
      actor,
      {
        kind: "umbuchung",
        date: "2026-12-31",
        description: "Ergebnisverwendung ohne Abschlussposten",
        lines: [
          { account: "7700", debit: 10000, credit: 0 },
          { account: "2900", debit: 0, credit: 10000 },
        ],
      },
      "2027-01-10",
    );
    await expect(abschluss.closeYear(actor, 2026, "2027-01-10")).rejects.toThrow(/7700.*keinen Posten/);
    const stand = await abschluss.jahresabschluss(2026, "2027-01-10");
    expect(stand.issues).toContainEqual({ tone: "fehler", text: expect.stringMatching(/7700.*keinen Posten/) });
    expect(await sql`select * from year_closings`).toEqual([]);
  });
});
