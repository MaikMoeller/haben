import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { TripInput } from "./trip-schema.ts";

/*
 * Fahrtenbuch (#1092): Fahrzeuge und Fahrten mit Postgres. Eine Fahrt ist mit dem Speichern fest, korrigiert wird mit
 * Storno und neuer Fahrt. Alle Angaben sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Fahrtenbuch (Postgres)", () => {
  let vehicles: typeof import("./vehicles.ts");
  let trips: typeof import("./trips.ts");
  let assets: typeof import("../buchhaltung/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = "2026-06-30";
  const year = { von: "2026-01-01", bis: "2026-12-31" };

  beforeAll(async () => {
    sql = await setupTestDb();
    vehicles = await import("./vehicles.ts");
    trips = await import("./trips.ts");
    assets = await import("../buchhaltung/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate trips, vehicles, leased_vehicles, assets, company, seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen) values (1, 'Testfirma', 'ist', 'SKR03')`;
  });

  const kombi = { name: "Kombi", licensePlate: "XX-HB 123", assignment: "privat" as const, assetId: null, leasedVehicleId: null };
  const create = async (input: Partial<Parameters<typeof vehicles.createVehicle>[1]> = {}) => (await vehicles.createVehicle(actor, { ...kombi, ...input })).id;

  const business = (
    vehicleId: string,
    startKm: number,
    endKm: number,
    day: string,
    more: Partial<Extract<TripInput, { kind: "betrieblich" }>> = {},
  ): TripInput => ({
    kind: "betrieblich",
    vehicleId,
    startDate: day,
    endDate: day,
    startKm,
    endKm,
    destination: "Musterstadt, Hauptstraße 1",
    detour: "",
    purpose: "Workshop",
    partner: "Kunde A",
    ...more,
  });
  const add = async (input: TripInput) => (await trips.createTrip(actor, input, today)).id;
  const log = (vehicleId: string, period = year) => trips.tripLog(vehicleId, period);
  /** Am Modul vorbei in die Datenbank, wie es nur mit direktem Zugriff geht */
  const direct = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      return work(tx);
    });

  describe("Fahrten", () => {
    it("speichert eine betriebliche Fahrt fest, versiegelt und mit Erfasser im Audit-Log", async () => {
      const vehicle = await create();
      const id = await add(business(vehicle, 10_000, 10_080, "2026-05-04", { detour: "über Beispielheim" }));

      expect((await log(vehicle)).entries).toMatchObject([
        { id, kind: "betrieblich", startKm: 10_000, endKm: 10_080, destination: "Musterstadt, Hauptstraße 1", detour: "über Beispielheim", reversedOn: null },
      ]);
      expect(await sql`select table_name, row_id from seals`).toMatchObject([{ table_name: "trips", row_id: id }]);
      expect(await sql`select actor from audit_log where table_name = 'trips'`).toMatchObject([{ actor }]);
      await expect(sql`update trips set purpose = 'anders'`).rejects.toThrow();
      await expect(sql`delete from trips`).rejects.toThrow();
      expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
    });

    it("verlangt Ziel und Zweck nur bei der betrieblichen Fahrt", async () => {
      const vehicle = await create();
      await expect(add(business(vehicle, 0, 10, "2026-05-04", { destination: " " }))).rejects.toThrow("Ziel");
      await expect(add(business(vehicle, 0, 10, "2026-05-04", { purpose: "" }))).rejects.toThrow("Zweck");
      await add({ kind: "privat", vehicleId: vehicle, startDate: "2026-05-04", endDate: "2026-05-10", startKm: 0, endKm: 10 });
      await add({ kind: "betriebsstaette", vehicleId: vehicle, startDate: "2026-05-11", endDate: "2026-05-11", startKm: 10, endKm: 20, destination: "" });
      await add({ kind: "stand", vehicleId: vehicle, date: "2026-05-12", km: 20 });
      expect((await log(vehicle)).entries.map((e) => e.kind)).toEqual(["privat", "betriebsstaette", "stand"]);
    });

    it("lehnt Fahrten in der Zukunft und verdrehte Angaben ab", async () => {
      const vehicle = await create();
      await expect(add(business(vehicle, 0, 10, "2026-07-01"))).rejects.toThrow("Zukunft");
      await expect(add(business(vehicle, 0, 10, "2026-05-04", { endDate: "2026-05-03" }))).rejects.toThrow("vor ihrem Beginn");
      await expect(add(business(vehicle, 10, 10, "2026-05-04"))).rejects.toThrow("höher");
    });

    it("lehnt überschneidende Kilometerstände ab und nennt den anderen Eintrag", async () => {
      const vehicle = await create();
      await add(business(vehicle, 10_000, 10_080, "2026-05-04"));
      await expect(add(business(vehicle, 10_070, 10_120, "2026-05-05"))).rejects.toThrow(
        "Die Kilometer überschneiden sich mit „Betriebliche Fahrt“ vom 04.05.2026 (10.000\u00a0km bis 10.080\u00a0km).",
      );
      await expect(add(business(vehicle, 10_080, 10_120, "2026-05-03"))).rejects.toThrow("04.05.2026");
      // Ein anderes Fahrzeug hat seinen eigenen Tacho
      await add(business(await create({ name: "Transporter" }), 10_070, 10_120, "2026-05-05"));
    });

    it("lässt von zwei gleichzeitigen, überschneidenden Fahrten nur eine zu", async () => {
      const vehicle = await create();
      const results = await Promise.allSettled([add(business(vehicle, 0, 100, "2026-05-04")), add(business(vehicle, 50, 150, "2026-05-04"))]);
      expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect((await log(vehicle)).entries).toHaveLength(1);
    });

    it("nimmt auch in der Datenbank keinen Kilometerstand mit Strecke an", async () => {
      const vehicle = await create();
      const stand = (endKm: number) =>
        direct(
          (tx) =>
            tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km) values (${vehicle}, 'stand', '2026-05-04', '2026-05-04', 0, ${endKm})`,
        );
      await expect(stand(100)).rejects.toThrow("trips_km");
      await stand(0);
    });

    it("lehnt ein unbekanntes und ein archiviertes Fahrzeug ab", async () => {
      await expect(add(business(crypto.randomUUID(), 0, 10, "2026-05-04"))).rejects.toThrow("Fahrzeug nicht gefunden");
      const vehicle = await create();
      await vehicles.archiveVehicle(actor, vehicle, true);
      await expect(add(business(vehicle, 0, 10, "2026-05-04"))).rejects.toThrow("archiviert");
      await vehicles.archiveVehicle(actor, vehicle, false);
      await add(business(vehicle, 0, 10, "2026-05-04"));
    });
  });

  describe("Storno", () => {
    it("hebt eine Fahrt auf, lässt sie sichtbar und gibt ihre Kilometer frei", async () => {
      const vehicle = await create();
      const wrong = await add(business(vehicle, 10_000, 10_800, "2026-05-04"));
      await trips.reverseTrip(actor, wrong);
      const right = await add(business(vehicle, 10_000, 10_080, "2026-05-04"));

      const { entries, summary } = await log(vehicle);
      expect(entries.map((e) => [e.id, e.reversedOn !== null])).toEqual([
        [right, false],
        [wrong, true],
      ]);
      expect(summary).toMatchObject({ total: 80, unrecorded: 0 });
      expect(await sql`select count(*)::int as n from seals where table_name = 'trips'`).toMatchObject([{ n: 3 }]);
    });

    it("geht nur einmal und nicht für ein Storno", async () => {
      const vehicle = await create();
      const id = await add(business(vehicle, 0, 10, "2026-05-04"));
      await trips.reverseTrip(actor, id);
      await expect(trips.reverseTrip(actor, id)).rejects.toThrow("bereits storniert");
      const [reversal] = await sql`select id from trips where reverses_id is not null`;
      await expect(trips.reverseTrip(actor, reversal!.id)).rejects.toThrow("nicht gefunden");
      await expect(trips.reverseTrip(actor, crypto.randomUUID())).rejects.toThrow("nicht gefunden");
    });

    it("geht auch an einem archivierten Fahrzeug", async () => {
      const vehicle = await create();
      const id = await add(business(vehicle, 0, 10, "2026-05-04"));
      await vehicles.archiveVehicle(actor, vehicle, true);
      await trips.reverseTrip(actor, id);
      expect((await log(vehicle)).summary.total).toBe(0);
    });

    it("trägt in der Datenbank dieselben Angaben wie die stornierte Zeile", async () => {
      const vehicle = await create();
      const id = await add(business(vehicle, 0, 10, "2026-05-04"));
      const reversal = (kind: string, reversesId: string) =>
        direct(
          (tx) => tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km, reverses_id)
            values (${vehicle}, ${kind}, '2026-05-04', '2026-05-04', 0, 10, ${reversesId})`,
        );
      await expect(reversal("privat", id)).rejects.toThrow("weicht von der Zeile");
      await trips.reverseTrip(actor, id);
      const [storno] = await sql`select id from trips where reverses_id is not null`;
      await expect(reversal("betrieblich", storno!.id)).rejects.toThrow("ist selbst ein Storno");
    });

    it("gilt von zwei gleichzeitigen nur einmal, das andere bekommt eine verständliche Meldung", async () => {
      const vehicle = await create();
      const id = await add({ kind: "privat", vehicleId: vehicle, startDate: "2026-05-04", endDate: "2026-05-04", startKm: 0, endKm: 10 });
      let begin = () => {};
      const begun = new Promise<void>((resolve) => {
        begin = resolve;
      });
      // Das erste Storno steht schon, ist aber noch nicht abgeschlossen; es hält wie reverseTrip das Fahrzeug
      const first = direct(async (tx) => {
        await tx`select 1 from vehicles where id = ${vehicle} for update`;
        await tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km, reverses_id)
          values (${vehicle}, 'privat', '2026-05-04', '2026-05-04', 0, 10, ${id})`;
        begin();
        await tx`select pg_sleep(0.3)`;
      });
      await begun;
      await expect(trips.reverseTrip(actor, id)).rejects.toThrow("bereits storniert");
      await first;
      expect(await sql`select 1 from trips where reverses_id is not null`).toHaveLength(1);
    });
  });

  describe("Auswertung", () => {
    it("rechnet Lücken über den Rand des Zeitraums mit und zeigt nur Fahrten daraus", async () => {
      const vehicle = await create();
      await add(business(vehicle, 0, 100, "2026-03-20"));
      await add(business(vehicle, 150, 250, "2026-04-10"));
      const { entries, summary } = await log(vehicle, { von: "2026-04-01", bis: "2026-06-30" });
      expect(entries).toHaveLength(1);
      expect(summary).toMatchObject({ business: 100, unrecorded: 50, total: 150, businessShare: 6_666 });
    });

    it("nennt als Tag der Erfassung und des Stornos den deutschen Kalendertag", async () => {
      const vehicle = await create();
      // 22:30 UTC ist in Deutschland im Sommer 00:30 am nächsten Tag
      await direct(async (tx) => {
        const [trip] = await tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km, created_at)
          values (${vehicle}, 'privat', '2026-05-04', '2026-05-04', 0, 10, '2026-05-11 22:30:00+00') returning id`;
        await tx`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km, created_at, reverses_id)
          values (${vehicle}, 'privat', '2026-05-04', '2026-05-04', 0, 10, '2026-05-20 22:30:00+00', ${trip!.id})`;
      });
      expect((await log(vehicle)).entries).toMatchObject([{ recordedOn: "2026-05-12", reversedOn: "2026-05-21" }]);
    });

    it("zählt den Weg zur Betriebsstätte je nach Rechtsform", async () => {
      const vehicle = await create();
      await add({ kind: "betriebsstaette", vehicleId: vehicle, startDate: "2026-04-10", endDate: "2026-04-10", startKm: 0, endKm: 100, destination: "" });
      expect((await log(vehicle)).summary.business).toBe(100);
      await sql`update company set rechtsform = 'gmbh'`;
      expect((await log(vehicle)).summary.business).toBe(0);
    });
  });

  describe("Fahrzeuge", () => {
    it("zeigt den letzten Stand, ohne Stornierte, und archivierte am Ende", async () => {
      const a = await create({ name: "Zweitwagen" });
      const b = await create({ name: "Kombi" });
      const alt = await create({ name: "Altwagen" });
      await vehicles.archiveVehicle(actor, alt, true);
      await add(business(a, 0, 100, "2026-05-04"));
      await trips.reverseTrip(actor, await add(business(a, 100, 900, "2026-05-05")));
      expect((await vehicles.listVehicles()).map((v) => [v.id, v.archived, v.hasTrips, v.last])).toEqual([
        [b, false, false, null],
        [a, false, true, { km: 100, date: "2026-05-04" }],
        [alt, true, false, null],
      ]);
    });

    it("lässt Name und Kennzeichen ändern, die Zuordnung ab dem ersten Eintrag nicht mehr", async () => {
      const id = await create();
      await vehicles.updateVehicle(actor, id, { ...kombi, assignment: "betrieblich" });
      await add(business(id, 0, 10, "2026-05-04"));
      await vehicles.updateVehicle(actor, id, { ...kombi, assignment: "betrieblich", licensePlate: "XX-HB 456" });
      expect(await vehicles.listVehicles()).toMatchObject([{ assignment: "betrieblich", licensePlate: "XX-HB 456" }]);
      await expect(vehicles.updateVehicle(actor, id, kombi)).rejects.toThrow("steht ab dem ersten Eintrag fest");
      await expect(sql`update vehicles set assignment = 'privat'`).rejects.toThrow("unveränderlich");

      // Auch ein stornierter Eintrag hält sie fest, er steht weiter im Fahrtenbuch
      await trips.reverseTrip(actor, (await log(id)).entries[0]!.id);
      expect(await vehicles.listVehicles()).toMatchObject([{ hasTrips: true, last: null }]);
      await expect(vehicles.updateVehicle(actor, id, kombi)).rejects.toThrow("steht ab dem ersten Eintrag fest");
      await expect(direct((tx) => tx`delete from vehicles where id = ${id}`)).rejects.toThrow("trips_vehicle_id_vehicles_id_fk");
    });

    it("verweist nur beim betrieblichen Fahrzeug auf Anlage oder Leasing und nur auf vorhandene", async () => {
      const asset = await assets.createAsset(actor, {
        name: "Transporter",
        kind: "kfz",
        method: "linear",
        acquisitionDate: "2026-01-10",
        cost: 3_000_000,
        usefulLifeMonths: 72,
      } as Parameters<typeof assets.createAsset>[1]);
      const id = await create({ assignment: "betrieblich", assetId: asset.id });
      expect(await vehicles.listVehicles()).toMatchObject([{ id, reference: "Transporter" }]);
      expect(await vehicles.vehicleReferences()).toEqual({ assets: [{ id: asset.id, name: "Transporter" }], leased: [] });
      await expect(create({ assetId: asset.id })).rejects.toThrow("betrieblichen Fahrzeug");
      await expect(create({ assignment: "betrieblich", assetId: crypto.randomUUID() })).rejects.toThrow("nicht gefunden");

      // Wird die Anlage gelöscht, bleibt das Fahrzeug
      await assets.deleteAsset(actor, asset.id);
      expect(await vehicles.listVehicles()).toMatchObject([{ id, assignment: "betrieblich", assetId: null, reference: null }]);
    });

    it("bietet nur Kraftfahrzeuge an, abgegangene nur verknüpft", async () => {
      const asset = async (name: string, kind: string, disposal: string | null = null) => {
        const [row] = await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, disposal_date)
          values (${name}, ${kind}, 'linear', '0520', '2026-01-10', 3000000, 72, ${disposal}) returning id`;
        return row!.id as string;
      };
      const printer = await asset("Drucker", "edv");
      const linked = await asset("Alt", "kfz", "2026-05-01");
      await asset("Verkauft", "kfz", "2026-05-01");
      await expect(create({ assignment: "betrieblich", assetId: printer })).rejects.toThrow("Anlage nicht gefunden");
      await create({ assignment: "betrieblich", assetId: linked });
      expect((await vehicles.vehicleReferences()).assets.map(({ name }) => name)).toEqual(["Alt"]);
    });

    it("bleibt, wenn sein Leasingfahrzeug gelöscht wird", async () => {
      await expect(create({ assignment: "betrieblich", leasedVehicleId: crypto.randomUUID() })).rejects.toThrow("Leasingfahrzeug nicht gefunden");
      const leased = await assets.createLeasedVehicle(actor, {
        name: "Leasing",
        listPrice: 4_000_000,
        drive: "verbrenner",
        rate: 100,
        vat: true,
        leaseStart: "2026-01-01",
        openingDate: null,
        leaseEnd: null,
        note: "",
      } as Parameters<typeof assets.createLeasedVehicle>[1]);
      const id = await create({ assignment: "betrieblich", leasedVehicleId: leased.id });
      await add(business(id, 0, 10, "2026-05-04"));
      expect(await vehicles.listVehicles()).toMatchObject([{ id, reference: "Leasing" }]);
      await assets.deleteLeasedVehicle(actor, leased.id);
      expect(await vehicles.listVehicles()).toMatchObject([{ id, reference: null, leasedVehicleId: null, assignment: "betrieblich" }]);
    });

    it("meldet ein unbekanntes Fahrzeug", async () => {
      await expect(vehicles.updateVehicle(actor, crypto.randomUUID(), kombi)).rejects.toThrow("nicht gefunden");
      await expect(vehicles.archiveVehicle(actor, crypto.randomUUID(), true)).rejects.toThrow("nicht gefunden");
    });
  });
});
