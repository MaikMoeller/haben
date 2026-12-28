import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, book, changeMarchTrip, kombiAsset, m, noCosts, onePercent, privateUseTestbed, quarter, reset, today, vehicle } from "./test-private-use.ts";

/* Was Karte und Formular zum Privatanteil zeigen (#1092), alle Angaben erfunden */

describe.skipIf(!testDatabaseUrl)("Übersicht zum Privatanteil (Postgres)", () => {
  privateUseTestbed();

  const overview = async (id: string, day = today) => {
    const [row] = await m.db.db.select().from(m.db.schema.vehicles).where(eq(m.db.schema.vehicles.id, id));
    return m.log.privateUseOverview(row!, 2026, day);
  };

  it("bietet Zeiträume mit privaten Kilometern an, nach ihrem Ende und bis sie gebucht sind", async () => {
    await reset();
    const { id } = await vehicle();
    expect(await overview(id)).toMatchObject({ periods: [3, 6, 45], postings: [], withVat: true, hasAsset: false, gbrPartners: null });
    expect((await overview(id, "2026-06-29"))?.periods).toEqual([3]);

    await book(quarter(id, { month: 3 }));
    expect((await overview(id))?.periods).toEqual([6, 45]);
    const closing = await book(quarter(id, { month: 45, costs: { ...noCosts, runningWithVat: 900_000 } }));
    expect((await overview(id))?.periods).toEqual([]);
    const states = async () =>
      (await overview(id))!.postings.map(({ month, date, reversedOn, isSettlement, settledByYear }) => [month, date, reversedOn, isSettlement, settledByYear]);
    expect(await states()).toEqual([
      [45, "2026-12-31", null, true, false],
      [3, "2026-03-31", null, false, true],
    ]);
    await m.log.reversePrivateUse(actor, closing.id);
    expect(await states()).toEqual([
      [45, "2026-12-31", expect.stringMatching(/^\d{4}-\d\d-\d\d$/), false, false],
      [3, "2026-03-31", null, false, false],
    ]);
    expect((await overview(id))?.periods).toEqual([6, 45]);
  });

  it("meldet Fahrten, die sich seit der Buchung geändert haben, am Zeitraum und nach dem Ausgleich nur am Jahr", async () => {
    await reset();
    const { id } = await vehicle();
    await book(quarter(id, { month: 3 }));
    const changed = async () => (await overview(id))!.postings.map(({ month, kmChanged }) => ({ month, kmChanged }));
    expect(await changed()).toEqual([{ month: 3, kmChanged: false }]);
    await changeMarchTrip(id);
    expect(await changed()).toEqual([{ month: 3, kmChanged: true }]);
    await book(quarter(id, { month: 45, costs: { ...noCosts, runningWithVat: 900_000 } }));
    expect((await changed()).every(({ kmChanged }) => !kmChanged)).toBe(true);
    // Nach dem Ausgleich meldet es das Jahr, nach dessen Storno wieder der März, eine stornierte Buchung nie
    await m.log.createTrip(actor, { vehicleId: id, startDate: "2026-07-01", endDate: "2026-07-01", kind: "privat", startKm: 14_000, endKm: 14_500 }, today);
    expect(await changed()).toEqual([
      { month: 45, kmChanged: true },
      { month: 3, kmChanged: false },
    ]);
    const [year, period] = (await overview(id))!.postings;
    await m.log.reversePrivateUse(actor, year!.id);
    expect(await changed()).toEqual([
      { month: 45, kmChanged: false },
      { month: 3, kmChanged: true },
    ]);
    await m.log.reversePrivateUse(actor, period!.id);
    expect((await changed()).every(({ kmChanged }) => !kmChanged)).toBe(true);
  });

  it("nennt den Ausgleich nur, solange Jahr und Zeiträume beide gelten, und den Storno am deutschen Tag", async () => {
    await reset();
    const { id } = await vehicle();
    const states = async () => (await overview(id))!.postings.map(({ month, isSettlement, settledByYear }) => [month, isSettlement, settledByYear]);
    const yearInput = quarter(id, { month: 45, costs: { ...noCosts, runningWithVat: 900_000 } });
    const first = await book(quarter(id));
    await m.log.reversePrivateUse(actor, first.id);
    const whole = await book(yearInput);
    // Das Quartal ist storniert: Das Jahr hat alles gebucht, nicht nur den Unterschied
    expect(await states()).toEqual([
      [45, false, false],
      [41, false, false],
    ]);
    await m.log.reversePrivateUse(actor, whole.id);
    await book(quarter(id));
    await book(quarter(id, { month: 42 }));
    expect((await states()).map(([month, isSettlement]) => [month, isSettlement])).toEqual([42, 41, 45, 41].map((month) => [month, false]));

    // 23:30 Uhr UTC ist in Deutschland schon der nächste Tag
    await m.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update trip_log_postings set created_at = '2027-01-10T23:30:00Z' where reverses_id = ${whole.id}`;
    });
    expect((await overview(id))!.postings.find((p) => p.month === 45)?.reversedOn).toBe("2027-01-11");
  });

  it("nennt die 1-%-Regel als Hindernis und die Gesellschafter der GbR", async () => {
    await reset("ist", "SKR04", "gbr");
    await m.stammdaten.saveGbrPartner(actor, { number: 1, name: "Testperson A" });
    const asset = await m.books.createAsset(actor, { ...kombiAsset, privateUse: onePercent });
    const { id } = await vehicle("Kombi", { assetId: asset.id });
    const result = await overview(id);
    expect(result).toMatchObject({ hasAsset: true, inputVat: null, gbrPartners: [{ number: 1, name: "Testperson A" }] });
    expect(result?.problem).toContain("1-%-Regel");
  });

  it("bietet Kleinunternehmern nur das Jahr an, fragt sie nicht nach Vorsteuer und zeigt in der GmbH nichts", async () => {
    await reset();
    const { id } = await vehicle();
    await m.sql`update company set kleinunternehmer = true`;
    expect(await overview(id)).toMatchObject({ withVat: false, periods: [45] });
    await m.sql`update company set rechtsform = 'gmbh', kleinunternehmer = false`;
    expect(await overview(id)).toBeNull();
  });
});
