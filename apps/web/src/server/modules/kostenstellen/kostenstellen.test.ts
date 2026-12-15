import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Kostenstellen (PostgreSQL, #313)", () => {
  let sql: postgres.Sql;
  let kostenstellen: typeof import("./index.ts");
  let db: typeof import("../../db/index.ts").db;
  const actor = "test-kostenstelle";

  beforeAll(async () => {
    sql = await setupTestDb();
    kostenstellen = await import("./index.ts");
    ({ db } = await import("../../db/index.ts"));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate cost_centers cascade`;
  });

  it("prüft die DATEV-Kennung und hält KOST1 und KOST2 getrennt", async () => {
    const { CostCenterError, createCostCenter, listCostCenters } = kostenstellen;
    await expect(createCostCenter(actor, { dimension: "kost1", code: "A-1", name: "Fahrzeug A" })).rejects.toBeInstanceOf(CostCenterError);
    await expect(createCostCenter(actor, { dimension: "kost1", code: "X".repeat(37), name: "Fahrzeug A" })).rejects.toBeInstanceOf(CostCenterError);
    await expect(createCostCenter(actor, { dimension: "kost1", code: "KFZ_A", name: " " })).rejects.toThrow(/Name/);
    await expect(createCostCenter(actor, { dimension: "kost1", code: "KFZ_A", name: "F".repeat(81) })).rejects.toThrow(/Name/);
    const kost1 = await createCostCenter(actor, { dimension: "kost1", code: " KFZ_A ", name: "Fahrzeug A" });
    const kost2 = await createCostCenter(actor, { dimension: "kost2", code: "KFZ_A", name: "Innenauftrag A" });
    expect(await listCostCenters()).toEqual([
      { id: kost1, dimension: "kost1", code: "KFZ_A", name: "Fahrzeug A", sphaere: null, archivedAt: null },
      { id: kost2, dimension: "kost2", code: "KFZ_A", name: "Innenauftrag A", sphaere: null, archivedAt: null },
    ]);
  });

  it("legt eine Kennung auch bei gleichzeitigem Speichern nur einmal an", async () => {
    const { CostCenterError, createCostCenter, listCostCenters } = kostenstellen;
    const input = { dimension: "kost1", code: "KFZ_A", name: "Fahrzeug A" } as const;
    const results = await Promise.allSettled([createCostCenter(actor, input), createCostCenter(actor, input)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(CostCenterError);
    expect(await listCostCenters()).toHaveLength(1);
  });

  it("löst alte Zuordnungen auch nach Archivierung auf und lässt keine neue Zuordnung zu", async () => {
    const { createCostCenter, listCostCenters, loadCostCenterCodes, renameCostCenter, setCostCenterArchived } = kostenstellen;
    const id = await createCostCenter(actor, { dimension: "kost1", code: "KFZ_A", name: "Fahrzeug A" });
    const assignment = { kost1Id: id };
    await renameCostCenter(actor, id, "Fahrzeug A · Archiv");
    await setCostCenterArchived(actor, id, true);
    await setCostCenterArchived(actor, id, true);
    expect(await listCostCenters()).toMatchObject([{ code: "KFZ_A", name: "Fahrzeug A · Archiv", archivedAt: expect.any(Date) }]);
    await expect(loadCostCenterCodes(db, assignment)).rejects.toThrow(/archiviert/);
    expect(await loadCostCenterCodes(db, assignment, { previous: assignment })).toEqual({ kost1: "KFZ_A", kost2: null });
    expect(await loadCostCenterCodes(db, assignment, { allowArchived: true })).toEqual({ kost1: "KFZ_A", kost2: null });
    await expect(loadCostCenterCodes(db, { kost2Id: id }, { allowArchived: true })).rejects.toThrow(/KOST1/);
    await expect(loadCostCenterCodes(db, { kost1Id: "00000000-0000-4000-8000-000000000001" })).rejects.toThrow(/nicht gefunden/);
    await setCostCenterArchived(actor, id, false);
    expect(await loadCostCenterCodes(db, assignment)).toEqual({ kost1: "KFZ_A", kost2: null });
    const log = await sql`select action, actor from audit_log where table_name = 'cost_centers' and row_id = ${id} order by id`;
    expect(log).toEqual([
      { action: "INSERT", actor },
      { action: "UPDATE", actor },
      { action: "UPDATE", actor },
      { action: "UPDATE", actor },
    ]);
  });

  it("hält Kennung und Dimension auch bei unmittelbaren Datenbankzugriffen stabil", async () => {
    const id = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KFZ_A", name: "Fahrzeug A" });
    await expect(sql`update cost_centers set code = 'KFZ_B' where id = ${id}`).rejects.toThrow();
    await expect(sql`update cost_centers set dimension = 'kost2' where id = ${id}`).rejects.toThrow();
    await expect(sql`delete from cost_centers where id = ${id}`).rejects.toThrow();
    await expect(sql`truncate cost_centers`).rejects.toThrow();
  });

  describe("Sphären an KOST1 (#497)", () => {
    const firma = (rechtsform: string, sphaeren: boolean) =>
      sql`insert into company (id, rechtsform, sphaeren) values (1, ${rechtsform}, ${sphaeren})
        on conflict (id) do update set rechtsform = excluded.rechtsform, sphaeren = excluded.sphaeren`;

    it("behält archivierte Standardkennungen und erlaubt freie Kennungen für neue Zuordnungen", async () => {
      const { createCostCenter, setCostCenterArchived, listCostCenters } = kostenstellen;
      await firma("gmbh", false);
      for (const code of ["1", "2", "9"]) {
        const id = await createCostCenter(actor, { dimension: "kost1", code, name: "Altbestand" });
        await setCostCenterArchived(actor, id, true);
      }
      await firma("gmbh", true);
      for (const [code, sphaere] of [
        ["1", "ideell"],
        ["2", "vermoegensverwaltung"],
        ["9", "sammelposten"],
      ] as const) {
        const input = { dimension: "kost1", code, name: "Neu", sphaere } as const;
        await expect(createCostCenter(actor, input)).rejects.toThrow(/schon/);
        await createCostCenter(actor, { ...input, code: `NEU_${code}` });
      }
      const alle = await listCostCenters();
      expect(alle.filter((k) => k.archivedAt).map((k) => k.sphaere)).toEqual([null, null, null]);
      expect(alle.filter((k) => !k.archivedAt).map((k) => k.sphaere)).toEqual(["ideell", "vermoegensverwaltung", "sammelposten"]);
    });

    it("legt eine Sphäre nur an KOST1, mit ihrer Kennung und bei eingeschalteten Sphären an", async () => {
      const { createCostCenter, listCostCenters } = kostenstellen;
      await firma("gmbh", false);
      await expect(createCostCenter(actor, { dimension: "kost1", code: "1", name: "Ideell", sphaere: "ideell" })).rejects.toThrow(/nicht eingeschaltet/);
      await firma("einzelunternehmen", true);
      await expect(createCostCenter(actor, { dimension: "kost1", code: "1", name: "Ideell", sphaere: "ideell" })).rejects.toThrow(/nicht eingeschaltet/);
      await firma("gmbh", true);
      await expect(createCostCenter(actor, { dimension: "kost2", code: "1", name: "Ideell", sphaere: "ideell" })).rejects.toThrow(/nur an KOST1/);
      await expect(createCostCenter(actor, { dimension: "kost1", code: "3", name: "Ideell", sphaere: "ideell" })).rejects.toThrow(/Kennung 3.*reserviert/);
      await expect(createCostCenter(actor, { dimension: "kost1", code: "9", name: "Sammel", sphaere: "zweckbetrieb" })).rejects.toThrow(/Sammelposten/);
      const sport = await createCostCenter(actor, { dimension: "kost1", code: "31", name: "Sportbetrieb", sphaere: "zweckbetrieb" });
      const sammel = await createCostCenter(actor, { dimension: "kost1", code: "9", name: "Sammelposten" });
      expect(await listCostCenters()).toEqual([
        { id: sport, dimension: "kost1", code: "31", name: "Sportbetrieb", sphaere: "zweckbetrieb", archivedAt: null },
        { id: sammel, dimension: "kost1", code: "9", name: "Sammelposten", sphaere: null, archivedAt: null },
      ]);
    });

    it("hält die Sphäre ab dem Anlegen fest, auch nach dem Archivieren und an der App vorbei", async () => {
      const { createCostCenter, renameCostCenter, setCostCenterArchived } = kostenstellen;
      await firma("gmbh", true);
      const id = await createCostCenter(actor, { dimension: "kost1", code: "4", name: "Vereinsheim", sphaere: "wirtschaftlich" });
      const ohne = await createCostCenter(actor, { dimension: "kost1", code: "41", name: "Später" });
      await renameCostCenter(actor, id, "Vereinsgaststätte");
      await setCostCenterArchived(actor, id, true);
      await expect(sql`update cost_centers set sphaere = 'zweckbetrieb' where id = ${id}`).rejects.toThrow(/Sphäre/);
      await expect(sql`update cost_centers set sphaere = null where id = ${id}`).rejects.toThrow(/Sphäre/);
      await expect(sql`update cost_centers set sphaere = 'wirtschaftlich' where id = ${ohne}`).rejects.toThrow(/Sphäre/);
      expect((await sql`select sphaere, archived_at is not null as archiviert from cost_centers where id = ${id}`)[0]).toEqual({
        sphaere: "wirtschaftlich",
        archiviert: true,
      });
    });

    it("lehnt unpassende Sphären auch beim unmittelbaren Einfügen ab", async () => {
      const einfuegen = (dimension: string, code: string, sphaere: string) =>
        sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values (${dimension}, ${code}, 'Test', ${sphaere}, 'test')`;
      await expect(einfuegen("kost2", "1", "ideell")).rejects.toThrow(/cost_centers_sphaere/);
      await expect(einfuegen("kost1", "2", "ideell")).rejects.toThrow(/cost_centers_sphaere/);
      await expect(einfuegen("kost1", "41", "zweckbetrieb")).rejects.toThrow(/cost_centers_sphaere/);
      await expect(einfuegen("kost1", "9", "wirtschaftlich")).rejects.toThrow(/cost_centers_sphaere/);
      await expect(einfuegen("kost1", "1", "sonstiges")).rejects.toThrow(/cost_centers_sphaere/);
      await einfuegen("kost1", "30", "zweckbetrieb");
      await einfuegen("kost1", "39", "zweckbetrieb");
      await einfuegen("kost1", "49", "wirtschaftlich");
    });
  });
});
