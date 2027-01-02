import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* CSV-Import von Fahrten (#4635) mit Postgres. Alle Fahrten, Kennzeichen und Orte sind erfunden. */

describe.skipIf(!testDatabaseUrl)("CSV-Import: Fahrten (Postgres)", () => {
  let csv: typeof import("./csv-import.ts");
  let logbook: typeof import("../fahrtenbuch/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = "2025-12-31";
  const year = { von: "2025-01-01", bis: "2025-12-31" };

  beforeAll(async () => {
    sql = await setupTestDb();
    csv = await import("./csv-import.ts");
    logbook = await import("../fahrtenbuch/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate trips, vehicles, company, seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen) values (1, 'Testfirma', 'ist', 'SKR03')`;
  });

  const vehicle = async (name: string, licensePlate: string, assignment: "privat" | "betrieblich" = "betrieblich") =>
    (await logbook.createVehicle(actor, { name, licensePlate, assignment, assetId: null, leasedVehicleId: null })).id;

  const HEADER = "Kennzeichen;Start;Ende;km von;km bis;End-Adresse;Fahrtart;Partner;Zweck";
  const file = (...rows: string[]) => new TextEncoder().encode([HEADER, ...rows].join("\r\n"));
  const business = (plate: string, day: string, from: number, to: number) => `${plate};${day};${day};${from};${to};Musterstadt;Geschäftlich;Kunde A;Workshop`;
  const personal = (plate: string, day: string, from: number, to: number) => `${plate};${day};${day};${from};${to};Zu Hause;Privat;;`;

  const options = (extra: Record<string, unknown> = {}) => csv.csvImportOptionsSchema.parse({ kind: "fahrten", ...extra });
  const preview = (bytes: Uint8Array, extra?: Record<string, unknown>) => csv.previewCsvImport(bytes, options(extra));
  const run = (bytes: Uint8Array, extra?: Record<string, unknown>) => csv.runCsvImport(actor, bytes, options(extra));
  const results = async (bytes: Uint8Array, extra?: Record<string, unknown>) =>
    (await preview(bytes, extra)).rows.map(({ line, status, message }) => [line, status, message]);
  const entries = async (id: string) => (await logbook.tripLog(id, year)).entries;
  const spans = async (id: string) => (await entries(id)).map(({ startKm, endKm }) => [startKm, endKm]);

  describe("erst ein Quartal, dann das ganze Jahr", () => {
    const quarter = [business("XX-HB 123", "07.01.25", 100, 180), personal("XX-HB 123", "08.01.25", 180, 200), business("XX-HB 456", "15.03.25", 5_000, 5_040)];
    const rest = [business("XX-HB 123", "02.06.25", 200, 260), personal("XX-HB 456", "24.12.25", 5_040, 5_100)];

    it("legt jede Fahrt einmal an, beim richtigen Fahrzeug, und nennt die vorhandenen", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      const van = await vehicle("Transporter", "xx hb456");

      expect(await run(file(...quarter))).toEqual({ created: 3, duplicates: 0, failed: 0, skipped: 0 });
      expect(await results(file(...quarter, ...rest))).toEqual([
        [2, "dublette", "Gibt es schon (Fahrzeug Kombi)"],
        [3, "dublette", "Gibt es schon (Fahrzeug Kombi)"],
        [4, "dublette", "Gibt es schon (Fahrzeug Transporter)"],
        [5, "neu", null],
        [6, "neu", null],
      ]);
      expect(await run(file(...quarter, ...rest))).toEqual({ created: 2, duplicates: 3, failed: 0, skipped: 0 });
      expect(await spans(kombi)).toEqual([
        [100, 180],
        [180, 200],
        [200, 260],
      ]);
      expect(await spans(van)).toEqual([
        [5_000, 5_040],
        [5_040, 5_100],
      ]);
      await expect(run(file(...quarter, ...rest))).rejects.toThrow("Nichts zu übernehmen");
      expect(await sql`select count(*)::int as n from trips`).toMatchObject([{ n: 5 }]);
    });

    it("erkennt die Fahrten auch nach einem Wechsel zwischen privat und betrieblich wieder", async () => {
      const before = await vehicle("Kombi privat", "XX-HB 123", "privat");
      await run(file(...quarter.slice(0, 2)));
      await logbook.archiveVehicle(actor, before, true);
      const after = await vehicle("Kombi", "XX-HB 123");

      expect((await results(file(...quarter.slice(0, 2), rest[0]!))).map(([, status, message]) => [status, message])).toEqual([
        ["dublette", "Gibt es schon (Fahrzeug Kombi privat, archiviert)"],
        ["dublette", "Gibt es schon (Fahrzeug Kombi privat, archiviert)"],
        ["neu", null],
      ]);
      await run(file(...quarter.slice(0, 2), rest[0]!));
      expect(await spans(after)).toEqual([[200, 260]]);
    });

    it("findet beides auch ohne Kennzeichen in der Datei und nennt eine andere Art beim archivierten Fahrzeug", async () => {
      const before = await vehicle("Kombi privat", "XX-HB 123", "privat");
      await run(file(...quarter.slice(0, 2)));
      await logbook.archiveVehicle(actor, before, true);
      const after = await vehicle("Kombi", "XX-HB 123");
      const withoutPlate = new TextEncoder().encode("Datum;km von;km bis;Art\n08.01.25;180;200;Privat\n07.01.25;100;180;Arbeitsweg");

      expect(await results(withoutPlate, { vehicleId: after })).toEqual([
        [2, "dublette", "Gibt es schon (Fahrzeug Kombi privat, archiviert)"],
        [3, "fehler", expect.stringMatching(/^Die Fahrt steht schon als „Betriebliche Fahrt“ .* bei „Kombi privat“\./)],
      ]);
    });

    it("hält gleiche Kilometer an einem anderen Tag nicht für dieselbe Fahrt", async () => {
      await vehicle("Kombi", "XX-HB 123");
      await run(file("XX-HB 123;07.01.25;08.01.25;100;180;;Privat;;"));
      const otherDays = ["08.01.25;08.01.25", "07.01.25;07.01.25"].map((days) => `XX-HB 123;${days};100;180;;Privat;;`);
      for (const other of otherDays) expect(await results(file(other))).toEqual([[2, "fehler", expect.stringContaining("Die Kilometer überschneiden sich")]]);
    });

    it("erkennt eine stornierte Fahrt nicht wieder", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      await run(file(quarter[0]!));
      await logbook.reverseTrip(actor, (await entries(kombi))[0]!.id);
      expect(await results(file(quarter[0]!))).toEqual([[2, "neu", null]]);
    });
  });

  it("speichert wie das Eintragen von Hand: versiegelt, mit Erfasser und zur Privatfahrt ohne Adresse", async () => {
    const kombi = await vehicle("Kombi", "XX-HB 123");
    await run(file(business("XX-HB 123", "07.01.2025", 100, 180), personal("XX-HB 123", "08.01.2025", 180, 200)));
    expect(await entries(kombi)).toMatchObject([
      { kind: "betrieblich", startDate: "2025-01-07", destination: "Musterstadt", purpose: "Workshop", partner: "Kunde A" },
      { kind: "privat", startDate: "2025-01-08", destination: "", purpose: "", partner: "" },
    ]);
    expect(await sql`select count(*)::int as n from seals where table_name = 'trips'`).toMatchObject([{ n: 2 }]);
    expect(await sql`select distinct actor from audit_log where table_name = 'trips'`).toMatchObject([{ actor }]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  describe("Fehler je Zeile", () => {
    it("nennt Zeile und Feld und übernimmt die übrigen", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      const bytes = file(
        "XX-HB 123;07.01.25;07.01.25;100;180;Musterstadt;Geschäftlich;;",
        business("XX-HB 999", "07.01.25", 100, 180),
        business("XX-HB 123", "08.01.99", 180, 200),
        `XX-HB 123;09.01.25;09.01.25;200;240;${"x".repeat(301)};Geschäftlich;;Workshop`,
        "XX-HB 123;10.01.25;09.01.25;240;250;;Privat;;",
        "XX-HB 123;10.01.25;10.01.25;260;250;;Privat;;",
        personal("XX-HB 123", "11.01.25", 260, 260),
        personal("XX-HB 123", "11.01.25", 260, 280),
      );
      expect(await results(bytes)).toEqual([
        [2, "fehler", "Zweck fehlt"],
        [3, "fehler", "Kennzeichen: Ein Fahrzeug mit „XX-HB 999“ gibt es nicht; leg es zuerst im Fahrtenbuch an"],
        [4, "fehler", "Der Eintrag liegt in der Zukunft."],
        [5, "fehler", "Ziel: Höchstens 300 Zeichen."],
        [6, "fehler", "Die Fahrt endet vor ihrem Beginn."],
        [7, "fehler", "Der Kilometerstand am Ende muss höher sein als zu Beginn."],
        [8, "uebersprungen", "0 km: Am Kilometerstand ändert sich nichts"],
        [9, "neu", null],
      ]);
      expect(await run(bytes)).toEqual({ created: 1, duplicates: 0, failed: 6, skipped: 1 });
      expect(await spans(kombi)).toEqual([[260, 280]]);
    });

    it("nennt bei einem Widerspruch zum Bestand den vorhandenen Eintrag und ändert ihn nicht", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      await run(file(business("XX-HB 123", "07.01.25", 100, 180)));
      const stored = "„Betriebliche Fahrt“ vom 07.01.2025 (100\u00a0km bis 180\u00a0km)";
      const bytes = file(personal("XX-HB 123", "07.01.25", 170, 190), personal("XX-HB 123", "07.01.25", 100, 180), personal("XX-HB 123", "06.01.25", 180, 200));
      expect(await results(bytes)).toEqual([
        [2, "fehler", `Die Kilometer überschneiden sich mit ${stored}. Prüf den Kilometerstand oder storniere den anderen Eintrag.`],
        [3, "fehler", `Die Fahrt steht schon als ${stored} bei „Kombi“. Stimmt die Art dort nicht, storniere den Eintrag zuerst.`],
        [4, "fehler", `Tag und Kilometerstand passen nicht zu ${stored}: Ein höherer Stand kann nicht an einem früheren Tag liegen.`],
      ]);
      await expect(run(bytes)).rejects.toThrow("Nichts zu übernehmen");
      expect(await entries(kombi)).toMatchObject([{ kind: "betrieblich", startKm: 100, endKm: 180, reversedOn: null }]);
    });

    it("übernimmt von zwei Zeilen, die sich widersprechen, keine; doppelte Zeilen einmal", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      await vehicle("Transporter", "XX-HB 456");
      const bytes = file(
        business("XX-HB 123", "07.01.25", 100, 180),
        personal("XX-HB 123", "07.01.25", 170, 200),
        business("XX-HB 123", "09.01.25", 200, 240),
        business("XX-HB 123", "09.01.25", 200, 240),
        // Dieselben Kilometer bei einem anderen Fahrzeug stören nicht
        business("XX-HB 456", "07.01.25", 100, 180),
      );
      expect(await results(bytes)).toEqual([
        [2, "fehler", "Die Kilometer überschneiden sich mit Zeile 3. Berichtige eine der beiden Zeilen."],
        [3, "fehler", "Die Kilometer überschneiden sich mit Zeile 2. Berichtige eine der beiden Zeilen."],
        [4, "neu", null],
        [5, "dublette", "Wie Zeile 4 (Fahrzeug Kombi)"],
        [6, "neu", null],
      ]);
      await run(bytes);
      expect(await spans(kombi)).toEqual([[200, 240]]);
    });

    it("misst eine Zeile nicht an einer, die schon am Fahrtenbuch scheitert", async () => {
      await vehicle("Kombi", "XX-HB 123");
      await run(file(business("XX-HB 123", "07.01.25", 100, 180)));
      expect(await results(file(personal("XX-HB 123", "07.01.25", 170, 200), personal("XX-HB 123", "07.01.25", 180, 220)))).toEqual([
        [2, "fehler", expect.stringContaining("„Betriebliche Fahrt“ vom 07.01.2025")],
        [3, "neu", null],
      ]);
    });
  });

  describe("Fahrzeug", () => {
    const withoutPlate = new TextEncoder().encode("Datum;km von;km bis;Art\n07.01.25;100;180;Privat");

    it("verlangt ohne Kennzeichen eine Wahl und nimmt das einzige Fahrzeug von selbst", async () => {
      await expect(preview(withoutPlate)).resolves.toMatchObject({
        problem: "Leg zuerst im Fahrtenbuch ein Fahrzeug an.",
        vehicle: { options: [], selected: null },
      });
      const van = await vehicle("Transporter", "XX-HB 456");
      await expect(preview(withoutPlate)).resolves.toMatchObject({ problem: null, vehicle: { selected: van }, counts: { neu: 1 } });
      const kombi = await vehicle("Kombi", "XX-HB 123");
      // Nach Namen sortiert, nicht danach, wann sie angelegt sind
      const options = [
        { id: kombi, label: "Kombi (XX-HB 123)" },
        { id: van, label: "Transporter (XX-HB 456)" },
      ];
      const problem = "Wähle unter „Spalten zuordnen“ das Fahrzeug für die Fahrten.";
      await expect(preview(withoutPlate)).resolves.toMatchObject({ problem, vehicle: { options, selected: null }, rows: [] });
      await expect(run(withoutPlate)).rejects.toThrow(problem);
      await expect(run(withoutPlate, { vehicleId: van })).resolves.toMatchObject({ created: 1 });
      expect(await spans(van)).toEqual([[100, 180]]);
    });

    it("weicht nicht auf ein anderes aus, wenn das gewählte inzwischen archiviert ist", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      await vehicle("Transporter", "XX-HB 456");
      await logbook.archiveVehicle(actor, kombi, true);
      await expect(run(withoutPlate, { vehicleId: kombi })).rejects.toThrow("Wähle unter");
      expect(await results(file(personal("XX-HB 123", "07.01.25", 100, 180)))).toEqual([
        [2, "fehler", "„Kombi“ ist archiviert. Stell das Fahrzeug wieder her, um etwas einzutragen."],
      ]);
    });

    it("rät nicht, wenn zwei aktive Fahrzeuge dasselbe Kennzeichen haben, und lässt eines wählen", async () => {
      await vehicle("Kombi privat", "XX-HB 123", "privat");
      const kombi = await vehicle("Kombi", "XX-HB 123");
      const bytes = file(personal("XX-HB 123", "07.01.25", 100, 180));
      expect(await results(bytes)).toEqual([[2, "fehler", expect.stringContaining("haben mehrere Fahrzeuge")]]);
      const { mapping } = await preview(bytes);
      await expect(run(bytes, { mapping: { ...mapping, licensePlate: null }, vehicleId: kombi })).resolves.toMatchObject({ created: 1 });
      expect(await spans(kombi)).toEqual([[100, 180]]);
    });
  });

  it("liest den eigenen Export in ein leeres Fahrzeug ein, ohne Stornos und Lücken", async () => {
    const kombi = await vehicle("Kombi", "XX-HB 123");
    const trip = { vehicleId: kombi, destination: "Köln; Messe", detour: "über Bonn", purpose: "Workshop", partner: "Kunde A" };
    await logbook.createTrip(actor, { kind: "stand", vehicleId: kombi, date: "2025-01-01", km: 100 }, today);
    await logbook.createTrip(actor, { ...trip, kind: "betrieblich", startDate: "2025-01-07", endDate: "2025-01-08", startKm: 100, endKm: 180 }, today);
    const wrong = { kind: "privat", vehicleId: kombi, startDate: "2025-01-09", endDate: "2025-01-09", startKm: 180, endKm: 190 } as const;
    await logbook.reverseTrip(actor, (await logbook.createTrip(actor, wrong, today)).id);
    await logbook.createTrip(actor, { ...wrong, kind: "betriebsstaette", destination: "Büro", startKm: 200, endKm: 212 }, today);

    const exported = await logbook.tripLogFile(kombi, year, "csv", today);
    if (exported?.format !== "csv") throw new Error("kein Export");
    const empty = await vehicle("Ersatz", "XX-HB 456");
    await expect(run(new TextEncoder().encode(exported.csv), { vehicleId: empty })).resolves.toEqual({ created: 3, duplicates: 0, failed: 0, skipped: 2 });
    const content = async (id: string) =>
      (await entries(id)).filter((entry) => !entry.reversedOn).map(({ id: _id, recordedOn: _recordedOn, ...entry }) => entry);
    expect(await content(empty)).toEqual(await content(kombi));
  });

  describe("gleichzeitig", () => {
    const rows = Array.from({ length: 50 }, (_, i) => business("XX-HB 123", "07.01.25", 100 + i * 10, 110 + i * 10));

    const importWaits = () =>
      expect
        .poll(() => sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`, { timeout: 5_000 })
        .toHaveLength(1);

    it("legt bei zwei Importen derselben Datei nichts doppelt an", async () => {
      await vehicle("Kombi", "XX-HB 123");
      const outcomes = await Promise.allSettled([run(file(...rows)), run(file(...rows))]);
      expect(outcomes.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
      expect(await sql`select count(*)::int as n from trips`).toMatchObject([{ n: 50 }]);
    });

    it("wartet auf eine Fahrt, die gerade von Hand entsteht, und prüft danach", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      // Hält das Fahrzeug wie createTrip, bis der Import wartet, und trägt dann eine Fahrt ein, mit der er sich überschneidet
      const importing = await sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', ${actor}, true)`;
        await tx`select 1 from vehicles where id = ${kombi} for update`;
        const started = run(file(personal("XX-HB 123", "07.01.25", 170, 200)));
        started.catch(() => undefined);
        await importWaits();
        await tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km) values (${kombi}, 'privat', '2025-01-07', '2025-01-07', 100, 180)`;
        return { started };
      });
      await expect(importing.started).rejects.toThrow("Nichts zu übernehmen");
      expect(await spans(kombi)).toEqual([[100, 180]]);
    });

    it("nimmt kein Fahrzeug, das erst während des Wartens entsteht, denn das ist nicht gesperrt", async () => {
      const kombi = await vehicle("Kombi", "XX-HB 123");
      const importing = await sql.begin(async (tx) => {
        await tx`select 1 from vehicles where id = ${kombi} for update`;
        const started = run(file(personal("XX-HB 456", "07.01.25", 100, 180)));
        started.catch(() => undefined);
        await importWaits();
        await vehicle("Transporter", "XX-HB 456");
        return { started };
      });
      await expect(importing.started).rejects.toThrow("Nichts zu übernehmen");
      await expect(run(file(personal("XX-HB 456", "07.01.25", 100, 180)))).resolves.toMatchObject({ created: 1 });
    });
  });

  it("nimmt 5.000 Fahrten in einem Zug und erkennt sie alle wieder", async () => {
    await vehicle("Kombi", "XX-HB 123");
    const many = file(...Array.from({ length: 5_000 }, (_, i) => personal("XX-HB 123", i < 2_500 ? "07.01.25" : "08.01.25", i * 3, i * 3 + 2)));
    await expect(run(many)).resolves.toMatchObject({ created: 5_000 });
    await expect(preview(many)).resolves.toMatchObject({ counts: { neu: 0, dublette: 5_000, fehler: 0 } });
  }, 60_000);
});
